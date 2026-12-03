const previewData = {};
const _jsx = (type, props) => ({ type, props });
const _jsxs = _jsx;
const _Fragment = 'Fragment';
const Box = 'Box', Button = 'Button', Column = 'Column', Row = 'Row', Text = 'Text';
const HStack = 'HStack', Image = 'Image', Link = 'Link', Rectangle = 'Rectangle', Spacer = 'Spacer', VStack = 'VStack', ZStack = 'ZStack';
const Overlay = { Content: 'OverlayContent' };
const ProgressView = 'ProgressView', LinearProgressIndicator = 'LinearProgressIndicator';
const modifier = name => (...args) => ({ name, args });
const background = modifier('background'), border = modifier('border'), buttonStyle = modifier('buttonStyle');
const containerBackground = modifier('containerBackground'), fillMaxWidth = modifier('fillMaxWidth'), font = modifier('font');
const height = modifier('height'), width = modifier('width'), foregroundStyle = modifier('foregroundStyle');
const lineLimit = modifier('lineLimit'), padding = modifier('padding'), paddingAll = modifier('paddingAll');
const layoutPriority = modifier('layoutPriority');
const accessibilityHidden = modifier('accessibilityHidden'), accessibilityLabel = modifier('accessibilityLabel');
const contentShape = modifier('contentShape'), cornerRadius = modifier('cornerRadius'), fixedSize = modifier('fixedSize');
const frame = modifier('frame'), offset = modifier('offset'), opacity = modifier('opacity'), privacySensitive = modifier('privacySensitive');
const strikethrough = modifier('strikethrough'), widgetURL = modifier('widgetURL');
const progressViewStyle = modifier('progressViewStyle'), tint = modifier('tint');
const shapes = { rectangle: () => ({}) };

// The bundled layouts receive the same identifiers as the Expo widget runtime.
globalThis.widgetPreviewGlobals = {
  previewData, _jsx, _jsxs, _Fragment, Box, Button, Column, Row, Text, HStack, Image, Link, Overlay, Rectangle, Spacer, VStack, ZStack,
  ProgressView, LinearProgressIndicator, progressViewStyle, tint,
  background, border, buttonStyle, containerBackground, fillMaxWidth, font, height, width, foregroundStyle, layoutPriority, lineLimit,
  padding, paddingAll, accessibilityHidden, accessibilityLabel, contentShape, cornerRadius, fixedSize, frame, offset, opacity,
  privacySensitive, strikethrough, widgetURL, shapes,
};

const pixels = value => `${value}px`;
const systemFonts = { caption: 12, caption2: 11, footnote: 13 };
const fontWeights = { medium: 500, semibold: 600, bold: 700 };
const alignments = { leading: 'flex-start', top: 'flex-start', center: 'center', trailing: 'flex-end' };
const arrangements = { start: 'flex-start', end: 'flex-end', center: 'center', spaceBetween: 'space-between' };

function dimension(el, key, value) {
  if (typeof value === 'number') el.style[key] = pixels(value);
}

function setModifiers(el, card, items) {
  for (const { name, args: [value, top = 0, right = 0, bottom = 0] } of items ?? []) {
    switch (name) {
      case 'foregroundStyle': el.style.color = value; break;
      case 'tint': el.style.color = value; break;
      case 'background': el.style.backgroundColor = value; break;
      case 'containerBackground': card.style.backgroundColor = value; break;
      case 'cornerRadius': dimension(el, 'borderRadius', value); break;
      case 'font':
        dimension(el, 'fontSize', value.size ?? systemFonts[value.textStyle]);
        el.style.fontWeight = fontWeights[value.weight] ?? 400;
        break;
      case 'frame':
        for (const key of ['width', 'height', 'minWidth', 'minHeight', 'maxHeight']) dimension(el, key, value[key]);
        if (value.width !== undefined) el.style.flex = 'none';
        if (value.maxWidth !== undefined && value.width === undefined) el.classList.add('fill-width');
        if (value.maxHeight !== undefined && value.height === undefined) el.classList.add('fill-height');
        if (value.alignment === 'topLeading') el.style.placeItems = 'start stretch';
        if (value.alignment === 'trailing') el.style.textAlign = 'end';
        break;
      case 'width': dimension(el, 'width', value); el.style.flexShrink = '0'; break;
      case 'height': dimension(el, 'height', value); el.style.flexShrink = '0'; break;
      case 'fillMaxWidth': el.classList.add('fill-width'); break;
      case 'padding': {
        const sides = typeof value === 'object' ? value : { leading: value, top, trailing: right, bottom };
        el.style.padding = [sides.top ?? sides.vertical, sides.trailing ?? sides.horizontal,
          sides.bottom ?? sides.vertical, sides.leading ?? sides.horizontal].map(part => pixels(part ?? sides.all ?? 0)).join(' ');
        break;
      }
      case 'paddingAll': dimension(el, 'padding', value); break;
      case 'lineLimit': el.classList.add('line'); el.style.webkitLineClamp = String(value); break;
      case 'accessibilityHidden': if (value) el.setAttribute('aria-hidden', 'true'); break;
      case 'accessibilityLabel': el.setAttribute('aria-label', value); break;
      case 'offset': el.style.transform = `translate(${pixels(value.x ?? 0)}, ${pixels(value.y ?? 0)})`; break;
      case 'opacity': el.style.opacity = value; break;
      case 'fixedSize': if (value.horizontal) el.style.flexShrink = '0'; break;
      case 'strikethrough': if (value.isActive) el.style.textDecoration = 'line-through'; break;
      case 'border': el.style.border = `${pixels(top || 1)} solid ${value}`; break;
      case 'buttonStyle':
      case 'contentShape':
      case 'layoutPriority':
      case 'privacySensitive':
      case 'progressViewStyle':
      case 'widgetURL':
        break;
      default: throw new Error(`Unknown modifier ${name}`);
    }
  }
}

function appendNode(parent, node, card, onComplete) {
  if (node == null || typeof node === 'boolean') return;
  if (Array.isArray(node)) {
    node.forEach(child => appendNode(parent, child, card, onComplete));
    return;
  }
  if (typeof node === 'string' || typeof node === 'number') {
    parent.append(document.createTextNode(node));
    return;
  }
  const { type, props } = node;
  if (type === _Fragment) {
    appendNode(parent, props.children, card, onComplete);
    return;
  }
  const el = document.createElement(type === Button ? 'button' : type === Text || type === Image ? 'span' : 'div');
  switch (type) {
    case Column:
    case VStack:
      el.classList.add('stack', 'v-stack');
      if (type === Column) el.style.alignItems = arrangements[props.horizontalAlignment] ?? 'stretch';
      el.style.justifyContent = arrangements[props.verticalArrangement] ?? 'flex-start';
      dimension(el, 'gap', props.spacing);
      break;
    case Row:
    case HStack:
      el.classList.add('stack', 'h-stack');
      el.style.alignItems = alignments[props.alignment ?? props.verticalAlignment] ?? 'center';
      el.style.justifyContent = arrangements[props.horizontalArrangement] ?? 'flex-start';
      dimension(el, 'gap', props.spacing);
      break;
    case Box:
    case ZStack: el.classList.add('stack', 'overlay'); break;
    case Overlay:
      el.classList.add('view-overlay');
      el.dataset.alignment = props.alignment ?? 'center';
      break;
    case Overlay.Content: el.classList.add('overlay-content'); break;
    case Text: {
      el.classList.add('text');
      el.style.color = props.color ?? '';
      dimension(el, 'fontSize', props.style?.fontSize);
      const weight = props.style?.fontWeight;
      if (weight && card.classList.contains('android')) {
        // Glance renders Android widget text with Normal and Bold weights.
        el.style.fontWeight = weight === 'bold' || Number(weight) >= 700 ? '700' : '400';
      }
      if (props.style?.textDecoration === 'lineThrough') el.style.textDecoration = 'line-through';
      if (props.maxLines) setModifiers(el, card, [lineLimit(props.maxLines)]);
      break;
    }
    case Spacer:
      el.classList.add('spacer');
      el.style.flexBasis = pixels(props.minLength ?? 0);
      break;
    case Rectangle: el.classList.add('rectangle'); break;
    case Link: el.style.display = 'contents'; break;
    case ProgressView:
    case LinearProgressIndicator: {
      const progress = props.progress ?? props.value;
      el.classList.add('progress-track');
      el.setAttribute('role', 'progressbar');
      el.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
      el.style.color = props.color ?? '';
      el.style.backgroundColor = props.trackColor ?? '';
      const fill = document.createElement('span');
      fill.style.width = `${progress * 100}%`;
      el.append(fill);
      break;
    }
    case Image: {
      const resource = props.source?.uri;
      if (resource === 'liflow_chore_widget_summary') {
        el.classList.add('android-summary');
        el.setAttribute('aria-hidden', 'true');
        break;
      }
      if (resource) {
        el.classList.add('symbol', 'square');
        el.dataset.drawable = resource;
        el.setAttribute('aria-hidden', 'true');
        if (resource === 'liflow_chore_widget_done') {
          el.classList.add('filled');
          el.textContent = '✓';
        }
        break;
      }
      const square = props.systemName.includes('square');
      el.classList.add('symbol', square ? 'square' : 'circle');
      if (props.systemName.includes('checkmark')) el.textContent = '✓';
      if (props.systemName === 'checkmark.square.fill') el.classList.add('filled');
      break;
    }
    case Button:
      el.type = 'button';
      el.classList.add('widget-button');
      if (props.label) el.setAttribute('aria-label', props.label);
      el.addEventListener('click', () => onComplete((props.onClick ?? props.onPress)()));
      break;
    default: throw new Error(`Unknown layout element ${type}`);
  }
  setModifiers(el, card, props.modifiers);
  appendNode(el, props.children, card, onComplete);
  parent.append(el);
}

function fitMediumCalendarRows(card) {
  // WidgetKit proposes a constrained height to the invisible sizing stack.
  // WebKit needs its line limits updated to model that height proposal.
  const rows = [...card.querySelectorAll('.view-overlay[data-alignment="topLeading"]')];
  if (rows.length === 0) return;
  const spaces = [...rows[0].parentElement.querySelectorAll(':scope > .spacer.fill-height')]
    .map(element => ({ element, limit: parseFloat(element.style.maxHeight) }))
    .sort((a, b) => a.limit - b.limit);
  spaces.forEach(({ element }) => { element.style.flex = '0 0 0px'; });
  const titles = rows.map(row => [...row.querySelectorAll('.v-stack > .text:first-child')]);
  titles.flat().forEach(title => { title.style.webkitLineClamp = '2'; });
  const last = rows.at(-1);
  const bottom = card.getBoundingClientRect().bottom - parseFloat(getComputedStyle(card).paddingBottom);
  for (const pair of titles.reverse()) {
    if (last.getBoundingClientRect().bottom <= bottom + 0.5) break;
    pair.forEach(title => { title.style.webkitLineClamp = '1'; });
  }
  let remaining = Math.max(0, bottom - last.getBoundingClientRect().bottom);
  spaces.forEach(({ element, limit }, index) => {
    const height = Math.min(limit, remaining / (spaces.length - index));
    element.style.flex = `0 0 ${height}px`;
    remaining -= height;
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const { sizes, samples, layouts, palette, calendarDescriptions } = previewData;
  const controls = Object.fromEntries(['kind', 'size', 'theme', 'sample', 'reset', 'status']
    .map(id => [id, document.getElementById(id)]));
  const complete = {};

  function syncSize() {
    const previous = controls.size.value;
    controls.size.replaceChildren(...Object.entries(sizes).map(([key, { label }]) =>
      new Option(key === 'large' && controls.kind.value === 'chores' ? '大（Android）' : label, key)));
    controls.size.value = Object.hasOwn(sizes, previous) ? previous : 'medium';
    const busy = controls.sample.querySelector('option[value="busy"]');
    const calendar = controls.kind.value === 'calendar';
    busy.hidden = !calendar;
    busy.disabled = !calendar;
    if (busy.selected && !calendar) controls.sample.value = 'sample';
  }

  function render() {
    try {
      const kind = controls.kind.value;
      const key = controls.size.value;
      const size = sizes[key];
      const theme = controls.theme.value;
      const sample = controls.sample.value;
      const isChores = kind === 'chores';
      const androidLarge = isChores && key === 'large';
      const iosSize = androidLarge ? sizes.medium : size;
      document.getElementById('ios-label').textContent = androidLarge ? 'iPhone（中）' : 'iPhone';
      document.querySelector('.comparison').style.setProperty('--preview-height', pixels(Math.max(size.android[1], iosSize.ios[1]) + 36));
      for (const os of ['android', 'ios']) {
        const stage = document.getElementById(os);
        stage.dataset.theme = theme;
        const [w, h] = (os === 'ios' ? iosSize : size)[os];
        if (os === 'android' && !isChores) {
          const variant = `${key}-${theme}-${sample}`;
          const img = document.createElement('img');
          img.className = 'calendar-picture';
          img.width = w;
          img.height = h;
          img.alt = calendarDescriptions[variant];
          img.src = `calendar/${variant}.png`;
          stage.replaceChildren(img);
          continue;
        }
        const card = document.createElement('div');
        card.className = `widget ${os}`;
        card.style.width = pixels(w);
        card.style.height = pixels(h);
        if (os === 'android') {
          card.style.backgroundColor = palette.surface[theme];
          card.style.borderColor = palette.border[theme];
          card.style.setProperty('--mark-outline', palette.muted[theme]);
          card.style.setProperty('--summary-fill', palette.accentSoft[theme]);
        }
        card.style.setProperty('--mark-fill', palette.accent[theme]);
        card.style.setProperty('--mark-ink', palette.accentInk[theme]);
        const layout = isChores ? layouts[os === 'android' ? 'androidChores' : 'iosChores'] : layouts.iosCalendar;
        const props = isChores && sample === 'sample' ? { ...samples.chores.sample, ...complete[os] } : samples[kind][sample];
        const environment = { colorScheme: theme, widgetFamily: iosSize.family, contentWidth: w, contentHeight: h };
        appendNode(card, layout(props, environment), card, update => {
          complete[os] = { ...complete[os], ...update };
          render();
          stage.querySelector('button')?.focus();
        });
        stage.replaceChildren(card);
        if (!isChores && os === 'ios' && key === 'medium') fitMediumCalendarRows(card);
      }
      controls.reset.disabled = !isChores || sample !== 'sample' || Object.keys(complete).length === 0;
      controls.status.textContent = '';
    } catch (error) {
      controls.status.textContent = 'ウィジェットを表示できませんでした。';
      console.error(error);
    }
  }

  controls.kind.addEventListener('change', syncSize);
  document.querySelector('form').addEventListener('change', render);
  controls.reset.addEventListener('click', () => {
    delete complete.android;
    delete complete.ios;
    render();
  });
  syncSize();
  controls.size.value = 'small';
  render();
});
