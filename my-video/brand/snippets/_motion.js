// IZI brand — общие GSAP-хелперы для всех роликов серии.
// Копируй в <script> композиции ПОСЛЕ создания таймлайна `tl` и до твинов.
// Все функции добавляют твины в переданный/глобальный таймлайн `tl`.
// Детерминированно: без Math.random(), Date.now(), сети.
//
// Ожидается, что выше объявлено:
//   const tl = gsap.timeline({ paused: true });
// и в конце:
//   window.__timelines["<id>"] = tl;

const TO = { opacity: 1, x: 0, y: 0, scale: 1 };

// Вход элемента: анимируем ОТ fromVars К нативной (CSS) позиции.
function show(sel, at, fromVars, dur, ease) {
  tl.fromTo(sel, fromVars, Object.assign({}, TO, { duration: dur || 0.6, ease: ease || "power3.out" }), at);
}

// Заливка прогресс-сегмента слева направо.
function fillBar(sel, at) {
  tl.fromTo(sel, { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: "power2.out", transformOrigin: "left center" }, at);
}

// Дыхание glow — атмосфера. Конечный repeat (seekable, без repeat:-1).
function breathe(sel, at, dur) {
  tl.fromTo(sel, { scale: 0.92, opacity: 0.22 }, { scale: 1.12, opacity: 0.5, duration: dur, ease: "sine.inOut", yoyo: true, repeat: 1 }, at);
}

// Вертикальный пуш-переход между сценами (кадр 1920 высотой).
// Выход старой сцены = часть перехода (отдельных exit-твинов на элементах не делаем).
function pushV(oldSel, newSel, T) {
  tl.to(oldSel, { y: -1920, duration: 0.5, ease: "power3.inOut" }, T);
  tl.fromTo(newSel, { y: 1920, opacity: 1 }, { y: 0, duration: 0.5, ease: "power3.inOut" }, T);
}

// Горизонтальный пуш (для 3-way / альтернативных переходов; кадр 1080 ширины).
function pushH(oldSel, newSel, T) {
  tl.to(oldSel, { x: -1080, duration: 0.5, ease: "power3.inOut" }, T);
  tl.fromTo(newSel, { x: 1080, opacity: 1 }, { x: 0, duration: 0.5, ease: "power3.inOut" }, T);
}

// Детерминированный счётчик числа. fmt(value) -> строка (по умолчанию целое).
// Пример fmt: v => "$" + Math.round(v).toLocaleString("ru-RU")
function countTo(sel, at, from, to, dur, fmt) {
  const el = document.querySelector(sel);
  const format = fmt || (v => String(Math.round(v)));
  const obj = { v: from };
  tl.fromTo(obj,
    { v: from },
    {
      v: to,
      duration: dur || 1.4,
      ease: "power1.out",
      onUpdate: () => { if (el) el.textContent = format(obj.v); }
    },
    at
  );
  // стартовое значение на момент входа в сцену
  if (el) tl.set(el, {}, at), el.textContent = format(from);
}

// Готовые форматтеры для countTo
const fmtInt = v => Math.round(v).toLocaleString("ru-RU");
const fmtMoney = v => "$" + Math.round(v).toLocaleString("ru-RU");
const fmtPct = v => Math.round(v) + "%";
const fmtSqm = v => Math.round(v).toLocaleString("ru-RU") + " ₾/м²";

// ============================================================================
//  VFX-хелперы (v2 «трендовый» слой). Требуют CSS из snippets/_vfx.css.
//  Все детерминированы и seekable. Гайдрейлы — в brand/DESIGN.md.
// ============================================================================

// FOCUS PULL: блюр→резкость. Анимирует CSS-переменную (var), не строку filter.
// el должен иметь в CSS: filter:blur(calc(var(--<varName>,0)*1px)).
function focusPull(sel, at, opts) {
  opts = opts || {};
  const v = opts.var || "--cb", fromBlur = opts.fromBlur != null ? opts.fromBlur : 22;
  const from = { scale: opts.scale != null ? opts.scale : 1.04, opacity: 0 };
  const to   = { scale: 1, opacity: 1, duration: opts.dur || 1.2, ease: opts.ease || "power3.out" };
  from[v] = fromBlur; to[v] = 0;
  tl.fromTo(sel, from, to, at);
}

// Расфокус ФОНА (без opacity/scale) — пара к focusPull на карточке.
function defocus(sel, at, toBlur, dur) {
  const from = {}, to = { duration: dur || 1.4, ease: "power2.inOut" };
  from["--bgb"] = 0; to["--bgb"] = (toBlur != null ? toBlur : 18);
  tl.fromTo(sel, from, to, at);
}

// FROSTED GLASS: вход плашки + нарастание backdrop-блюра (var --fb).
function glassCard(sel, at, opts) {
  opts = opts || {};
  const toBlur = opts.toBlur != null ? opts.toBlur : 16;
  const from = { y: opts.y != null ? opts.y : 90, opacity: 0 };
  const to   = { y: 0, opacity: 1, duration: opts.dur || 0.9, ease: opts.ease || "power3.out" };
  from["--fb"] = opts.fromBlur != null ? opts.fromBlur : 0; to["--fb"] = toBlur;
  tl.fromTo(sel, from, to, at);
}

// KINETIC TYPE: слова выезжают из масок. ВАЖНО: сдвиг в px (yPercent в рендере не работает).
// Селектор указывает на .kwi внутри .kw (см. _vfx.css). hide — высота скрытия в px.
function kineticLine(sel, at, opts) {
  opts = opts || {};
  tl.fromTo(sel, { y: opts.hide != null ? opts.hide : 130 },
    { y: 0, duration: opts.dur || 0.6, ease: opts.ease || "power3.out", stagger: opts.stagger != null ? opts.stagger : 0.085 }, at);
}

// NUMBER SWEEP: счётчик + специулярный блик по цифре.
// numSel — элемент числа; sweepSel — оверлей .ns-sweep.
function numberSweep(numSel, sweepSel, at, from, to, opts) {
  opts = opts || {};
  show(numSel, at, { scale: 0.7, opacity: 0 }, 0.6, "back.out(1.5)");
  countTo(numSel, at + 0.1, from, to, opts.dur || 1.3, opts.fmt || fmtInt);
  tl.fromTo(sweepSel, { x: -700 }, { x: 1200, duration: opts.sweepDur || 1.0, ease: "power2.inOut" }, at + (opts.sweepAt != null ? opts.sweepAt : 1.1));
}

// PREMIUM WIPE: градиент-занавес поднимается, под ним свопится новая сцена, занавес уходит.
// newScene ДОЛЖНА стартовать за кадром: tl.set(newScene,{y:1920},0) объявить заранее.
function wipeTo(wipeSel, newScene, at, opts) {
  opts = opts || {};
  tl.fromTo(wipeSel, { y: 1920 }, { y: 0, duration: 0.5, ease: "power3.in" }, at);
  tl.set(newScene, { y: 0 }, at + 0.5);
  tl.to(wipeSel, { y: -1920, duration: 0.65, ease: "power3.out" }, at + 0.55);
}

// PARALLAX DEPTH: разно-скоростной зум/пан слоёв (CSS .layer внутри .depth-stage).
// layers — массив {sel, from, to} ; dur — длина сцены. ease:none для линейного дрейфа.
function parallaxDepth(layers, at, dur) {
  layers.forEach(L => tl.fromTo(L.sel, L.from, Object.assign({ duration: dur, ease: "none" }, L.to), at));
}
