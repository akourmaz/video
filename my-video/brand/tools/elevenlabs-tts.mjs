#!/usr/bin/env node
/**
 * elevenlabs-tts.mjs — генератор озвучки для роликов IZI через ElevenLabs.
 *
 * Drop-in замена azure-tts.mjs: тот же vo.json на входе, тот же narration.wav +
 * vo-timemap.json на выходе. Встаёт в ворота G4 «Озвучка» (см. brand/REEL-PLAYBOOK.md):
 *   по-сценный VO → ffmpeg mp3→wav → ffprobe длительности → concat с паузами → тайм-карта.
 *
 * ВАЖНО про free-тариф:
 *   • 10 000 кредитов/мес (≈10 мин речи на multilingual_v2). На multilingual_v2 1 кредит ≈ 1 символ,
 *     на turbo/flash v2.5 — 0.5 кредита/символ (вдвое больше речи из той же квоты).
 *   • Вывод только mp3 до 128 kbps → синтезируем mp3, конвертим в WAV 24kHz mono ffmpeg-ом.
 *   • Free НЕ даёт коммерческой лицензии (нужна атрибуция ElevenLabs). Для публикации
 *     продающих роликов — минимум Starter ($5/мес). Free годится для теста/выбора голоса.
 *
 * Требует переменную окружения:
 *   ELEVENLABS_API_KEY — ключ из кабинета: аватар → API Keys → Create API Key (формат sk_…)
 *
 * Использование:
 *   node brand/tools/elevenlabs-tts.mjs <reel-dir>             # озвучить по <reel-dir>/vo.json
 *   node brand/tools/elevenlabs-tts.mjs --voices               # голоса аккаунта (id + язык)
 *   node brand/tools/elevenlabs-tts.mjs --audition "текст" id1,id2 [модели]  # сэмплы голосов
 *       [модели] через запятую для сравнения, напр. eleven_v3,eleven_multilingual_v2
 *
 * Формат <reel-dir>/vo.json (совместим с azure-tts.mjs, плюс ElevenLabs-поля):
 *   {
 *     "voice": "EXAVITQu4vr4xnSDxMaL",   // voice_id; необяз. — дефолт Sarah (см. DEFAULT_VOICE)
 *     "model": "eleven_v3",               // необяз. — дефолт eleven_v3 (см. DEFAULT_MODEL)
 *     "gap":   0.3,                        // пауза между сценами, сек
 *     "voice_settings": {                  // необяз. — стиль голоса (значения по умолчанию ниже)
 *       "stability": 0.5, "similarity_boost": 0.75, "style": 0, "use_speaker_boost": true
 *     },
 *     "scenes": [
 *       { "id": "hook", "text": "Текст хука…" },
 *       { "id": "s1",   "text": "Текст…", "voice": "другой_id", "voice_settings": {…} }
 *     ]
 *   }
 *
 * Результат в <reel-dir>:
 *   vo/<id>.wav            — отдельная сцена (24 kHz, mono, PCM16)
 *   narration.wav          — склейка с паузами (то, что слушает HyperFrames)
 *   vo-timemap.json        — { gap, total, scenes:[{id,dur,start,end}] }
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- настройки по умолчанию ------------------------------------------------
const DEFAULT_VOICE = 'EXAVITQu4vr4xnSDxMaL';            // Sarah — голос IZI по умолчанию (читает RU через v3)
const DEFAULT_MODEL = 'eleven_v3';                       // самая выразительная модель (работает на текущем тарифе)
const DEFAULT_VOICE_SETTINGS = { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true };
const OUTPUT_FORMAT = 'mp3_44100_128';                   // максимум, доступный на free
const SAMPLE_RATE = 24000;                               // WAV после конвертации — как у azure-tts
const API = 'https://api.elevenlabs.io/v1';
const __dir = dirname(fileURLToPath(import.meta.url));

const KEY = process.env.ELEVENLABS_API_KEY;

function requireKey() {
  if (!KEY) {
    console.error(
      '\n✗ Не задан ELEVENLABS_API_KEY.\n' +
      '  В этом окне PowerShell выполни (подставь свой ключ):\n\n' +
      '    $env:ELEVENLABS_API_KEY = "sk_…"\n\n' +
      '  Ключ: кабинет ElevenLabs → аватар (низ меню) → API Keys → Create API Key.\n'
    );
    process.exit(1);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Синтез одной реплики → Buffer (mp3). С ретраями на 429/5xx (важно для free). */
async function synthesize(text, voiceId, modelId, voiceSettings, languageCode) {
  const url = `${API}/text-to-speech/${voiceId}?output_format=${OUTPUT_FORMAT}`;
  const body = { text, model_id: modelId, voice_settings: voiceSettings };
  if (languageCode) body.language_code = languageCode; // поддерживается turbo/flash v2.5, не multilingual_v2

  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify(body),
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());

    const errText = await res.text().catch(() => '');
    if (res.status === 401) throw new Error(`401 — ключ неверный или нет прав. ${errText.slice(0, 300)}`);
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = 1500 * attempt;
      console.warn(`  ⏳ ${res.status} — повтор через ${wait} мс (попытка ${attempt}/3)…`);
      await sleep(wait);
      continue;
    }
    throw new Error(`ElevenLabs TTS ${res.status} ${res.statusText}: ${errText.slice(0, 400)}`);
  }
}

/** mp3 (Buffer) → WAV 24kHz mono PCM16 на диск (формат как у azure-tts для одинакового concat). */
function mp3ToWav(mp3Buf, wavPath) {
  const tmp = wavPath.replace(/\.wav$/, '.mp3');
  writeFileSync(tmp, mp3Buf);
  execFileSync('ffmpeg', [
    '-y', '-i', tmp, '-ar', String(SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
  ], { stdio: 'ignore' });
  rmSync(tmp, { force: true });
}

/** Длительность аудио в секундах через ffprobe. */
function probeDuration(file) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=nokey=1:noprint_wrappers=1',
    file,
  ]);
  return parseFloat(out.toString().trim());
}

// ---- режим: список голосов -------------------------------------------------
async function listVoices() {
  requireKey();
  const res = await fetch(`${API}/voices`, { headers: { 'xi-api-key': KEY } });
  if (!res.ok) throw new Error(`voices ${res.status}: ${await res.text()}`);
  const { voices = [] } = await res.json();
  console.log(`\nГолоса аккаунта (${voices.length}):\n`);
  for (const v of voices) {
    const lang = v.labels?.language || v.fine_tuning?.language || '—';
    const desc = v.labels?.description || v.labels?.accent || '';
    console.log(`  ${v.voice_id}  ${(v.name || '').padEnd(18)} ${String(v.category).padEnd(10)} ${String(lang).padEnd(8)} ${desc}`);
  }
  console.log('\nСкопируй нужный voice_id (первая колонка) в vo.json → "voice".');
  console.log('Для русского голоса используй модель eleven_multilingual_v2 (по умолчанию).\n');
}

// ---- режим: прослушка голосов ----------------------------------------------
async function audition(text, idsArg, modelArg) {
  requireKey();
  const ids = (idsArg || DEFAULT_VOICE).split(',').map((s) => s.trim()).filter(Boolean);
  // можно передать несколько моделей через запятую (напр. eleven_v3,eleven_multilingual_v2)
  // чтобы сравнить звучание одного голоса на разных моделях
  const models = (modelArg || DEFAULT_MODEL).split(',').map((s) => s.trim()).filter(Boolean);
  const dir = join(__dir, '_audition_el');
  mkdirSync(dir, { recursive: true });
  console.log(`\nГенерирую сэмплы (модели: ${models.join(', ')}) в ${dir}\n`);
  for (const id of ids) {
    for (const model of models) {
      try {
        const mp3 = await synthesize(text, id, model, DEFAULT_VOICE_SETTINGS);
        const file = join(dir, `${id}__${model}.mp3`);
        writeFileSync(file, mp3);
        console.log(`  ✓ ${id}  [${model}]  →  ${file}`);
      } catch (e) {
        // одна модель может быть недоступна на тарифе — не валим остальные сэмплы
        console.warn(`  ✗ ${id}  [${model}]  — ${e.message.slice(0, 160)}`);
      }
    }
  }
  console.log('\nПрослушай и выбери — voice_id (и модель) пропишем в vo.json.\n');
}

// ---- режим: озвучка ролика -------------------------------------------------
async function buildReel(reelDir) {
  requireKey();
  const root = resolve(reelDir);
  const cfgPath = join(root, 'vo.json');
  if (!existsSync(cfgPath)) {
    console.error(`✗ Нет файла ${cfgPath}. Создай vo.json (см. шапку скрипта).`);
    process.exit(1);
  }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const voice = cfg.voice || DEFAULT_VOICE;
  const model = cfg.model || DEFAULT_MODEL;
  const gap = cfg.gap ?? 0.3;
  const baseSettings = { ...DEFAULT_VOICE_SETTINGS, ...(cfg.voice_settings || {}) };
  const scenes = cfg.scenes || [];
  if (!scenes.length) {
    console.error('✗ В vo.json нет сцен (scenes[]).');
    process.exit(1);
  }

  // прикидка расхода кредитов, чтобы не сжечь месячную квоту незаметно
  const chars = scenes.reduce((n, s) => n + (s.text ? s.text.length : 0), 0);
  const creditFactor = /turbo|flash/.test(model) ? 0.5 : 1;
  console.log(`\nОзвучка «${root}»\n  голос: ${voice}   модель: ${model}   пауза: ${gap}с   сцен: ${scenes.length}`);
  console.log(`  символов: ${chars}  ≈ ${Math.round(chars * creditFactor)} кредитов (free-квота 10 000/мес)\n`);

  const voDir = join(root, 'vo');
  mkdirSync(voDir, { recursive: true });

  // 1) синтез по-сценно (последовательно — щадим лимит free)
  const timemap = [];
  let cursor = 0;
  for (const [i, sc] of scenes.entries()) {
    if (!sc.id || !sc.text) { console.error(`✗ Сцена #${i} без id/text.`); process.exit(1); }
    const sceneVoice = sc.voice || voice;
    const sceneSettings = { ...baseSettings, ...(sc.voice_settings || {}) };
    process.stdout.write(`  [${i + 1}/${scenes.length}] ${sc.id} (${sceneVoice}) … `);
    const mp3 = await synthesize(sc.text, sceneVoice, sc.model || model, sceneSettings, sc.language_code || cfg.language_code);
    const file = join(voDir, `${sc.id}.wav`);
    mp3ToWav(mp3, file);
    const dur = probeDuration(file);
    timemap.push({ id: sc.id, dur: +dur.toFixed(3), start: +cursor.toFixed(3), end: +(cursor + dur).toFixed(3) });
    cursor += dur + gap; // следующая сцена стартует после VO + пауза
    console.log(`${dur.toFixed(2)}с (старт ${timemap.at(-1).start.toFixed(2)}с)`);
  }
  const total = +(cursor - gap).toFixed(3); // без хвостовой паузы

  // 2) тишина-разделитель
  const silence = join(voDir, '_silence.wav');
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', `anullsrc=r=${SAMPLE_RATE}:cl=mono`,
    '-t', String(gap), '-c:a', 'pcm_s16le', silence,
  ], { stdio: 'ignore' });

  // 3) склейка scene/silence/scene/… → narration.wav (re-encode pcm — без сюрпризов с WAV-заголовками).
  const abs = (p) => p.replace(/\\/g, '/');
  const listLines = [];
  scenes.forEach((sc, i) => {
    listLines.push(`file '${abs(join(voDir, `${sc.id}.wav`))}'`);
    if (i < scenes.length - 1) listLines.push(`file '${abs(silence)}'`);
  });
  const listPath = join(voDir, '_concat.txt');
  writeFileSync(listPath, listLines.join('\n'), 'utf8');
  const narration = join(root, 'narration.wav');
  execFileSync('ffmpeg', [
    '-y', '-f', 'concat', '-safe', '0', '-i', listPath,
    '-c:a', 'pcm_s16le', '-ar', String(SAMPLE_RATE), '-ac', '1', narration,
  ], { stdio: 'ignore' });

  // 4) тайм-карта
  const timeFile = join(root, 'vo-timemap.json');
  writeFileSync(timeFile, JSON.stringify({ voice, model, gap, total, scenes: timemap }, null, 2), 'utf8');

  console.log(`\n✓ narration.wav  (${total.toFixed(2)}с,  ${scenes.length} сцен + паузы ${gap}с)`);
  console.log(`✓ vo-timemap.json\n`);
  console.log('Тайм-карта (старт каждой сцены для таймлайна):');
  for (const s of timemap) console.log(`  ${s.id.padEnd(8)} start=${s.start.toFixed(2)}  dur=${s.dur.toFixed(2)}`);
  console.log(`\nВставь в index.html (внутри #root, video → muted):`);
  console.log(`  <audio id="vo" src="narration.wav" data-start="0" data-track-index="0" data-volume="1"></audio>`);
  console.log(`  и data-duration="${total.toFixed(2)}" на #root\n`);
}

// ---- разбор аргументов -----------------------------------------------------
const argv = process.argv.slice(2);
try {
  if (argv[0] === '--voices') {
    await listVoices();
  } else if (argv[0] === '--audition') {
    await audition(argv[1] || 'Привет! Это пробная озвучка для роликов IZI о недвижимости в Грузии.', argv[2], argv[3]);
  } else if (argv[0] && !argv[0].startsWith('--')) {
    await buildReel(argv[0]);
  } else {
    console.log('Использование:\n' +
      '  node brand/tools/elevenlabs-tts.mjs <reel-dir>            # озвучить по <reel-dir>/vo.json\n' +
      '  node brand/tools/elevenlabs-tts.mjs --voices              # голоса аккаунта (id + язык)\n' +
      '  node brand/tools/elevenlabs-tts.mjs --audition "текст" id1,id2 [модели]  # сэмплы голосов\n' +
      '      [модели] — через запятую, для сравнения, напр. eleven_v3,eleven_multilingual_v2\n');
  }
} catch (e) {
  console.error(`\n✗ ${e.message}\n`);
  process.exit(1);
}
