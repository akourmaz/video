# IZI — Motion / VFX / Sound layer v2 (дизайн)

> Дата: 2026-05-29. Статус: **утверждён, готов к плану реализации.**
> Контекст: серия вертикальных Reels «Недвижимость Грузии» (бренд IZI, HyperFrames, GSAP).
> Связано: [`2026-05-29-izi-hyperframes-design.md`](./2026-05-29-izi-hyperframes-design.md) (база дизайн-системы),
> `brand/DESIGN.md`, `brand/snippets/`.

## 1. Задача

Сделать ролики **трендовыми и «дорогими»** за счёт современного motion/VFX-языка
(кинематографичная глубина, зум, фокус-блюр, кинетика текста, премиум-переходы) **+ звуковой полировки**,
встроив всё это **системно** (хелперы + правила), а не разово на каждом ролике.

## 2. Ограничения формата (фильтры решений)

- Вертикаль **1080×1920**, ≤60с, 30fps.
- **Mute-safe:** лента часто играет без звука → смысл несёт экранный текст + анимация. Звук = слой полировки.
- Premium-dark + ясность/доверие → никакого агрессивного джиттера/glitch; язык = Apple/Aescripts «дорогой».
- **Детерминизм HyperFrames:** seek-driven, никаких `Math.random()`/`Date.now()`/сети в логике кадра.

## 3. Принятые решения (зафиксированы пользователем)

- **Тех-уровень: ГИБРИД.** База — GSAP/CSS (все 6 приёмов на каждом ролике). WebGL — **точечно**
  для интро/аутро/atmosphere-бет (там, где есть пространство/сцена). 80% роликов = data/текст → им WebGL не нужен.
- **6 приёмов в систему:** cinematic depth/parallax, focus-pull (blur), frosted glass, kinetic type,
  number sweep, premium wipe.
- **Звук: SFX + бэкинг, без голоса.** Голос (RU-TTS/живой) — отдельно позже.

### Подтверждающие демо (референс, не трогать)
- GSAP/CSS: `my-video/reel-vfx-demo/` → `renders/reel-vfx-demo_2026-05-29_16-45-28.mp4` (6 приёмов).
- WebGL: `my-video/reel-vfx-webgl/` → `renders/reel-vfx-webgl_2026-05-29_17-06-13.mp4` (3D-город, преломление, частицы).

## 4. Архитектура (где что живёт)

| Файл | Действие | Содержимое |
|---|---|---|
| `brand/snippets/_motion.js` | дополнить | новые хелперы (см. §5); старые `show/fillBar/breathe/pushV/pushH/countTo` остаются |
| `brand/snippets/_vfx.css` | новый | CSS для depth-слоёв, frosted-glass, kinetic-масок, sweep-блика, wipe |
| `brand/snippets/webgl-atmosphere.html` | новый | дроп-ин Three.js-блок (§6) |
| `brand/snippets/sfx.html` | новый | **статические `<audio>`-теги** звука (§7); `_sfx.js` = заметка-редирект |
| `brand/sfx/*.wav` | новый | библиотека SFX (whoosh/pop/impact/shimmer + ambient) |
| `brand/DESIGN.md` | дополнить | разделы «Грамматика VFX», «Когда WebGL», «Звуковой слой», «Гайдрейлы рендера» |

## 5. API хелперов движения (GSAP/CSS)

Все добавляют твины в общий `tl`, детерминированы, seekable.

- `focusPull(sel, at, {fromBlur=22, dur=1.2})` — расфокус→резкость через CSS-переменную
  `filter:blur(calc(var(--b,0)*1px))` + `gsap.fromTo(el,{"--b":fromBlur},{"--b":0})`. **Не** анимировать строку `filter`.
- `glassCard(sel, at, {fromBlur=0, toBlur=16})` — вход frosted-плашки (`backdrop-filter` через `--fb`), y/opacity.
- `kineticLine(sel, at, {stagger=0.085, hide=130})` — текст по словам из масок.
  Разметка: `.kw`(overflow:hidden, `data-layout-allow-overflow`) > `.kwi`. **Сдвиг в `y` пикселях**, не `yPercent`.
- `numberSweep(sel, at, from, to, {fmt, dur=1.3})` — `countTo` + специулярный блик (translateX оверлея).
- `wipeTo(oldScene, newScene, at)` — градиент/luma-wipe-занавес (вместо `pushV` для «дорогих» стыков).
  Целевая сцена должна стартовать за кадром: `tl.set(newScene,{y:1920},0)`, swap под занавесом.
- `parallaxDepth(stageSel, at, dur)` — разно-скоростной scale/x/y для CSS-слоёв (skyline/фото) = глубина.

## 6. WebGL-блок (точечно)

`webgl-atmosphere.html` — параметризуемый Three.js-снипет.

- Подключение: UMD `https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js` (его **видит линтер** →
  активируется hf-seek-адаптер; ESM-`import` линтер не распознаёт → контракт падает).
- `renderAt(time)` рисует **строго** время HyperFrames; подписка на `hf-seek`; первый кадр из `window.__hfThreeTime||0`.
- Детерминизм: seeded PRNG (`mulberry32`) при сборке сцены, **никакого** `Math.random/Date.now/performance.now` в кадре.
- `renderer.setSize(1080,1920,false)`, `setPixelRatio(1)`.
- Готовые беты: 3D-город (камера-проезд + `FogExp2` + sun-sprite), `MeshPhysicalMaterial transmission`
  (реальное преломление), `Points` золотая пыль (additive).
- Canvas = фон-слой `z-index:0`; DOM-текст/хром поверх (с тенями для читаемости на 3D).

## 7. Звуковой слой

- ⚠ **Только статические `<audio>`-теги** в HTML. JS-инъекция аудио (appendChild) в рендер НЕ попадает
  (проверено: audioCount=0 при инъекции, =5 при статических тегах → mp4 получает aac-дорожку).
- Формат: `<audio src="sfx/<name>.wav" data-start="<тайм-метка твина>" data-track-index="<n>" data-volume="0..1">`,
  блок первым в `#root` (как narration). Снипет-шаблон: `brand/snippets/sfx.html`.
- **Файлы ВНУТРИ папки ролика** (`<reel>/sfx/`): CLI раздаёт папку ролика как корень, `../brand/sfx/` → 404.
  Конвейер: копируем `brand/sfx/*.wav` → `<reel>/sfx/`.
- Таксономия: `whoosh`→переходы, `pop`→буллеты/цифры, `impact`→hero/энд-карта, `shimmer`→sweep/частицы.
- Дорожки: `0`=голос (позже), `1`=тихий бэкинг (на весь ролик), `2+`=SFX.
- **Mute-safe** остаётся законом. Источники файлов: роялти-фри (freesound / Pixabay / mixkit) или генерация (мастер — `brand/sfx/`).

## 8. Гайдрейлы рендера (в DESIGN.md «Чего НЕ делаем»)

- `yPercent`/`xPercent` **не отрабатывают** в рендере на inline-block → только `y`/`x` в px.
- Блюр — через CSS-переменную, не строкой `filter`.
- Сцена с верхним `z-index` **обязана** стартовать за кадром (`tl.set(scene,{y:1920},0)` или приходить через `pushV`),
  иначе перекроет ролик с t=0.
- Любая WebGL-анимация = `f(time)`.
- Проверка **покадрово**: `render` → `ffmpeg -ss t -frames:v 1` → смотреть. `validate`/`inspect` логику анимации не ловят.
- `inspect`-overflow в пре-ролле может врать из-за догрузки шрифта; намеренный overflow → `data-layout-allow-overflow`.

## 9. Раскатка

1. Реализовать §4 (хелперы + CSS + WebGL-снипет + sfx + правки DESIGN.md).
2. Новые ролики из карты тем — сразу на v2.
3. Эталоны (`5-shagov`, `tseny-tbilisi`) ретрофитим **опционально, позже**.
4. Демо `reel-vfx-demo` / `reel-vfx-webgl` остаются как живой референс приёмов.

## 10. Вне рамок (YAGNI / позже)

- Голосовая озвучка (RU-TTS/живой голос) и её синхронизация.
- WebGL post-processing (BokehPass DoF, bloom-пассы) — пока не нужно, эффект достигается материалами/туманом.
- Локальные woff2-шрифты вместо Google Fonts `<link>` (для прод-офлайн-рендера; сейчас кеш инлайнит).
- Ретрофит существующих эталонов.

---
*Примечание: репозиторий не под git (`git: false`) — design-doc не коммитится, хранится как файл.*
