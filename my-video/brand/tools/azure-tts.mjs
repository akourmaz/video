#!/usr/bin/env node
/**
 * azure-tts.mjs — генератор русской озвучки для роликов IZI через Azure AI Speech.
 *
 * Встаёт в ворота G4 «Озвучка» (см. brand/REEL-PLAYBOOK.md):
 *   по-сценный VO → ffprobe длительности → ffmpeg concat с паузами → narration.wav + тайм-карта.
 *
 * Требует переменные окружения:
 *   AZURE_SPEECH_KEY     — ключ ресурса Speech (Keys and Endpoint → KEY 1)
 *   AZURE_SPEECH_REGION  — регион ресурса, напр. westeurope  (Location/Region)
 *
 * Использование:
 *   node brand/tools/azure-tts.mjs <reel-dir>            # озвучить по <reel-dir>/vo.json
 *   node brand/tools/azure-tts.mjs --audition "текст"    # сэмпл во всех русских голосах
 *   node brand/tools/azure-tts.mjs --voices              # список доступных ru-RU голосов
 *
 * Формат <reel-dir>/vo.json:
 *   {
 *     "voice": "ru-RU-SvetlanaNeural",   // необязательно (дефолт ниже)
 *     "rate":  "0%",                      // скорость речи, напр. "-8%"
 *     "gap":   0.3,                        // пауза между сценами, сек
 *     "scenes": [
 *       { "id": "hook", "text": "Текст хука…" },
 *       { "id": "s1",   "text": "Текст первой сцены…" }
 *     ]
 *   }
 *
 * Результат в <reel-dir>:
 *   vo/<id>.wav            — отдельная сцена (24 kHz, mono, PCM16)
 *   narration.wav          — склейка с паузами (то, что слушает HyperFrames)
 *   vo-timemap.json        — { gap, total, scenes:[{id,dur,start,end}] }
 *   + печать тайм-карты для вставки в таймлайн.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- настройки по умолчанию ------------------------------------------------
const DEFAULT_VOICE = 'ru-RU-SvetlanaNeural';
const RU_VOICES = ['ru-RU-SvetlanaNeural', 'ru-RU-DmitryNeural', 'ru-RU-DariyaNeural'];
const OUTPUT_FORMAT = 'riff-24khz-16bit-mono-pcm'; // WAV PCM16 24kHz mono — удобно для ffmpeg concat
const SAMPLE_RATE = 24000;
const __dir = dirname(fileURLToPath(import.meta.url));

const KEY = process.env.AZURE_SPEECH_KEY;
const REGION = process.env.AZURE_SPEECH_REGION;

function requireCreds() {
  if (!KEY || !REGION) {
    console.error(
      '\n✗ Не заданы переменные окружения Azure.\n' +
      '  В этом окне PowerShell выполни (подставь свои значения):\n\n' +
      '    $env:AZURE_SPEECH_KEY = "ВАШ_КЛЮЧ"\n' +
      '    $env:AZURE_SPEECH_REGION = "westeurope"\n\n' +
      '  Ключ и регион: портал Azure → ресурс Speech → «Keys and Endpoint».\n'
    );
    process.exit(1);
  }
}

const xmlEscape = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Синтез одной реплики → ArrayBuffer WAV. С ретраями на 429/5xx (важно для free F0). */
async function synthesize(text, voice, rate = '0%') {
  const ssml =
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ru-RU">` +
    `<voice name="${voice}"><prosody rate="${rate}">${xmlEscape(text)}</prosody></voice></speak>`;
  const url = `https://${REGION}.tts.speech.microsoft.com/cognitiveservices/v1`;

  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': OUTPUT_FORMAT,
        'User-Agent': 'izi-hyperframes',
      },
      body: ssml,
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());

    const body = await res.text().catch(() => '');
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = 1500 * attempt;
      console.warn(`  ⏳ ${res.status} — повтор через ${wait} мс (попытка ${attempt}/3)…`);
      await sleep(wait);
      continue;
    }
    throw new Error(`Azure TTS ${res.status} ${res.statusText}: ${body.slice(0, 300)}`);
  }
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
  requireCreds();
  const res = await fetch(
    `https://${REGION}.tts.speech.microsoft.com/cognitiveservices/voices/list`,
    { headers: { 'Ocp-Apim-Subscription-Key': KEY } }
  );
  if (!res.ok) throw new Error(`voices/list ${res.status}: ${await res.text()}`);
  const all = await res.json();
  const ru = all.filter((v) => v.Locale === 'ru-RU');
  console.log(`\nДоступные русские голоса (${ru.length}):\n`);
  for (const v of ru) console.log(`  ${v.ShortName.padEnd(28)} ${v.Gender.padEnd(7)} ${v.VoiceType}`);
  console.log('');
}

// ---- режим: прослушка голосов ----------------------------------------------
async function audition(text) {
  requireCreds();
  const dir = join(__dir, '_audition');
  mkdirSync(dir, { recursive: true });
  console.log(`\nГенерирую сэмплы в ${dir}\n`);
  for (const voice of RU_VOICES) {
    const buf = await synthesize(text, voice);
    const file = join(dir, `${voice}.wav`);
    writeFileSync(file, buf);
    console.log(`  ✓ ${voice}  →  ${file}`);
  }
  console.log('\nПрослушай и выбери — имя голоса пропишем в vo.json.\n');
}

// ---- режим: озвучка ролика -------------------------------------------------
async function buildReel(reelDir) {
  requireCreds();
  const root = resolve(reelDir);
  const cfgPath = join(root, 'vo.json');
  if (!existsSync(cfgPath)) {
    console.error(`✗ Нет файла ${cfgPath}. Создай vo.json (см. шапку скрипта).`);
    process.exit(1);
  }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const voice = cfg.voice || DEFAULT_VOICE;
  const rate = cfg.rate || '0%';
  const gap = cfg.gap ?? 0.3;
  const scenes = cfg.scenes || [];
  if (!scenes.length) {
    console.error('✗ В vo.json нет сцен (scenes[]).');
    process.exit(1);
  }

  const voDir = join(root, 'vo');
  mkdirSync(voDir, { recursive: true });
  console.log(`\nОзвучка «${root}»\n  голос: ${voice}   скорость: ${rate}   пауза: ${gap}с   сцен: ${scenes.length}\n`);

  // 1) синтез по-сценно (последовательно — щадим лимит free F0)
  const timemap = [];
  let cursor = 0;
  for (const [i, sc] of scenes.entries()) {
    if (!sc.id || !sc.text) { console.error(`✗ Сцена #${i} без id/text.`); process.exit(1); }
    const sceneVoice = sc.voice || voice; // можно переопределить голос на сцену (диалоги)
    process.stdout.write(`  [${i + 1}/${scenes.length}] ${sc.id} (${sceneVoice}) … `);
    const buf = await synthesize(sc.text, sceneVoice, sc.rate || rate);
    const file = join(voDir, `${sc.id}.wav`);
    writeFileSync(file, buf);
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
  //    Пути в concat-листе абсолютные (forward-slash) — резолвятся независимо от cwd.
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
  writeFileSync(timeFile, JSON.stringify({ voice, rate, gap, total, scenes: timemap }, null, 2), 'utf8');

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
    await audition(argv[1] || 'Привет! Это пробная озвучка для роликов IZI о недвижимости в Грузии.');
  } else if (argv[0] && !argv[0].startsWith('--')) {
    await buildReel(argv[0]);
  } else {
    console.log('Использование:\n' +
      '  node brand/tools/azure-tts.mjs <reel-dir>          # озвучить по <reel-dir>/vo.json\n' +
      '  node brand/tools/azure-tts.mjs --audition "текст"  # сэмпл всех русских голосов\n' +
      '  node brand/tools/azure-tts.mjs --voices            # список ru-RU голосов\n');
  }
} catch (e) {
  console.error(`\n✗ ${e.message}\n`);
  process.exit(1);
}
