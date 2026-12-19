'use strict';
(() => {
const $ = id => document.getElementById(id);
const {songs, tracks, room} = JSON.parse($('config').textContent);
const codes = [...'OABCDE'];
const names = ['원곡','나래','서하','다온','채린','여울'];
const normalOrder = [0,1,2,3,4,5];
const candidates = normalOrder.slice(1);
const eligible = [1,2,4];
const emptyPicks = () => ({songs:songs.map(() => null), memo:''});
const storageKey = 'yuri-25-web-v1-' + room;
let regular = emptyPicks(), round = emptyPicks(), final = [];
let lastBlind = '', storageOk = true;
const cueNames = ['처음부터', '첫 후렴', '2절', '브리지', '마지막 후렴'];
const two = x => String(x).padStart(2, '0');
function clock(t, tenths=false) {
  const n = tenths ? Math.round(t * 10) : Math.floor(t) * 10;
  return Math.floor(n / 600) + ':' + two(Math.floor(n / 10) % 60) + (tenths ? '.' + n % 10 : '');
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const press = (button, on) => button.setAttribute('aria-pressed', String(on));
const label = (id, txt) => $(id).querySelector('span').textContent = txt;

let index = 0, slot = 1, previous = 2, lastCast = 1, previousCast = 2;
let order = normalOrder, blind = false, revealed = false, allSongs = false;
const picks = () => blind ? round : regular;
const choice = () => picks().songs[index];
const sampleName = i => '샘플 ' + codes[i];
const displayName = i => masked() && i ? sampleName(i) : names[order[i]];
function restore() {
  try {
    const state = JSON.parse(localStorage.getItem(storageKey));
    if (!state) return;
    const valid = p => Array.isArray(p?.songs) && p.songs.length === songs.length &&
      p.songs.every(v => v === null || candidates.includes(v)) && typeof p.memo === 'string';
    if (!valid(state.regular) || !valid(state.round) || !Array.isArray(state.order) ||
        state.order[0] !== 0 || state.order.slice().sort().join() !== normalOrder.join() ||
        !state.order.every(i => normalOrder.includes(i)) || !Array.isArray(state.final) ||
        !state.final.every(i => eligible.includes(i)) || new Set(state.final).size !== state.final.length ||
        state.final.length > 2) return;
    regular = state.regular; round = state.round; final = state.final;
    if (typeof state.lastBlind === 'string') lastBlind = state.lastBlind;
    blind = !!state.blind; revealed = blind && !!state.revealed;
    if (blind) order = state.order;
  } catch { storageOk = false; }
}
function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({regular, round, final, order, blind, revealed, lastBlind}));
    storageOk = true;
  } catch { storageOk = false; }
  $('expiry').textContent = storageOk ? '이 브라우저에만 저장됩니다. 주최자에게 자동 전송되지 않습니다.' :
    '브라우저 저장이 차단됐습니다. 이 탭을 닫기 전에 기록을 내려받으세요.';
}
restore();
let loop = false, relay = false, range = songs[index].recommendations[0].slice(0, 2);
let parked = 0, playing = false, mark = null, lastVolume = 75;
const song = () => songs[index];
const number = () => two(index + 1);
const voiceKey = () => 's' + codes[order[mark.slot]].toLowerCase();
const key = () => mark ? voiceKey() : number() + 'O';
const duration = () => tracks[key()].duration;
const endTime = () => relay && !mark ? song().hookEnd : duration();
const cycling = () => loop && !mark;
const masked = () => blind && !revealed;

// One clock, six simultaneously scheduled sources, independent channel gains.
// No media-element seeking or decoding is involved in a version switch.
let ctx, output, graph = null, bank = null, pending = null, failure = '';
const speech = new Map();
function initAudio(unlock=false) {
  if (!ctx) {
    ctx = new AudioContext({sampleRate:48000, latencyHint:'playback'});
    output = ctx.createGain();
    output.gain.value = +$('volume').value / 100;
    output.connect(ctx.destination);
  }
  if (unlock && ctx.state !== 'running') ctx.resume().catch(reportError);
}
function reportError(error) {
  halt();
  playing = false;
  failure = '음원을 불러오지 못했어요. 연결을 확인하고 재생을 다시 눌러 주세요.';
  console.error(error);
  render();
}
async function decode(id) {
  const media = tracks[id];
  const control = pending.control;
  const response = await fetch('audio/' + id + '.opus', {
    credentials: 'omit', signal: control.signal, referrerPolicy:'no-referrer'
  });
  if (!response.ok) throw Error('Audio request failed ' + response.status);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== media.bytes) throw Error('Incomplete audio');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  if (hex !== media.sha256) throw Error('Unexpected audio revision');
  if (control.signal.aborted) throw new DOMException('Stale song','AbortError');
  const buffer = await ctx.decodeAudioData(bytes);
  if (Math.abs(buffer.duration - media.duration) > .015) throw Error('Duration mismatch');
  return buffer;
}
function buffers() {
  if (mark) return speech.has(voiceKey()) ? [speech.get(voiceKey())] : null;
  return bank?.id === index ? bank.buffers : null;
}
async function prepare() {
  if (pending || buffers()) return;
  const id = index, reference = !!mark;
  pending = {id, reference, control: new AbortController()};
  const job = pending;
  const timeout = setTimeout(() => job.control.abort(), 75000);
  try {
    initAudio(playing);
    if (reference) {
      const name = pending.voice = voiceKey();
      speech.set(name, await decode(name));
    } else {
      const values = await Promise.all(codes.map(c => decode(number() + c)));
      if (id === index) bank = {id, buffers:values};
    }
  } catch (error) {
    job.control.abort();
    if (!job.stale && id === index && reference === !!mark && (!mark || pending.voice === voiceKey())) reportError(error);
  } finally {
    clearTimeout(timeout);
    pending = null;
    if (!failure) start();
  }
}
function time() {
  if (!graph) return parked;
  const t = graph.offset + Math.max(0, ctx.currentTime - graph.when);
  const r = graph.range;
  return r && t >= r[1] ? r[0] + (t - r[1]) % (r[1] - r[0]) : Math.min(t, graph.end);
}
function ramp(param, target, at, length=.018) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at);
  else {
    const held = param.value;
    param.cancelScheduledValues(at);
    param.setValueAtTime(held, at);
  }
  param.linearRampToValueAtTime(target, at + length);
}
function weight(i) {
  const id = mark ? voiceKey() : number() + codes[i];
  if (!mark && order[slot] !== i) return 0;
  return $('match').checked ? tracks[id].gain : 1;
}
function mix() {
  if (!graph) return;
  const at = ctx.currentTime;
  graph.channels.forEach((ch, i) => ramp(ch.gain, weight(i), at));
}
function halt() {
  if (!graph) return;
  parked = time();
  const old = graph;
  graph = null;
  clearInterval(old.timer);
  const at = ctx.currentTime;
  ramp(old.bus.gain, 0, at, .006);
  old.sources.forEach(node => node.stop(at + .007));
}
function scheduleEdges(g) {
  // Soften the splice on the audio clock, including while the tab is hidden.
  const scheduled = ctx.currentTime + 90;
  while (g.edge <= scheduled) {
    if (g.edge > ctx.currentTime + .005) {
      g.envelope.gain.setValueAtTime(1, g.edge - .004);
      g.envelope.gain.linearRampToValueAtTime(0, g.edge);
      g.envelope.gain.linearRampToValueAtTime(1, g.edge + .004);
    }
    g.edge += g.range[1] - g.range[0];
  }
}
function start() {
  if (playing) initAudio(true);
  if (!buffers()) {
    render();
    prepare();
    return;
  }
  if (!playing || graph) { render(); return; }
  const r = cycling() ? range.slice() : null;
  if (r && (parked < r[0] || parked >= r[1])) parked = r[0];
  if (!r && parked >= endTime()) parked = relay ? song().cues[1] : 0;
  const g = {
    offset:parked, end:endTime(), range:r, sources:[], channels:[],
    bus:ctx.createGain(), envelope:ctx.createGain()
  };
  g.envelope.connect(g.bus).connect(output);
  buffers().forEach((data, i) => {
    const source = ctx.createBufferSource(), channel = ctx.createGain();
    source.buffer = data;
    channel.gain.value = weight(i);
    source.connect(channel).connect(g.envelope);
    if (r) { source.loop = true; source.loopStart = r[0]; source.loopEnd = r[1]; }
    g.sources.push(source);
    g.channels.push(channel);
  });
  g.when = ctx.currentTime + .008;
  g.bus.gain.setValueAtTime(0, g.when).linearRampToValueAtTime(1, g.when + .006);
  if (r) {
    g.edge = g.when + r[1] - parked;
    scheduleEdges(g);
    g.timer = setInterval(() => scheduleEdges(g), 30000);
  } else {
    const edge = g.when + g.end - parked;
    g.envelope.gain.setValueAtTime(1, Math.max(g.when, edge - .008));
    g.envelope.gain.linearRampToValueAtTime(0, edge);
  }
  graph = g;
  g.sources[0].onended = () => {
    if (graph !== g) return;
    graph = null;
    clearInterval(g.timer);
    parked = g.end;
    if (mark) return resumeSong();
    if (index < songs.length - 1 && (relay || $('next').checked)) return select(index + 1, relay, allSongs);
    playing = relay = allSongs = false;
    render();
  };
  g.sources.forEach(source => {
    source.start(g.when, g.offset);
    if (!r) source.stop(g.when + g.end - g.offset);
  });
  render();
}
function transport(t, play) {
  halt();
  failure = '';
  parked = clamp(t, 0, duration());
  playing = play;
  start();
}
function toggle() {
  if (playing) { halt(); playing = false; render(); }
  else transport(time(), true);
}
function seek(t, play=playing) {
  if (!mark) {
    if (cycling() && (t < range[0] || t >= range[1])) loop = false;
    if (relay && (t < song().cues[1] || t >= song().hookEnd)) relay = false;
  }
  transport(clamp(t, 0, duration() - .001), play);
}
function select(i, hooks=false, full=false) {
  allSongs = full;
  halt();
  if (pending && (pending.id !== i || pending.reference)) {
    pending.stale = true;
    pending.control.abort();
  }
  if (index !== i) bank = null;
  mark = null;
  loop = false;
  relay = hooks;
  index = i;
  range = song().recommendations[0].slice(0, 2);
  transport(full ? 0 : hooks ? song().cues[1] : 0, true);
}
function reference(i) {
  if (mark && (!i || i === mark.slot)) return resumeSong();
  halt();
  if (!mark) mark = {time:parked, playing};
  mark.slot = i || lastCast;
  transport(0, true);
}
function resumeSong() {
  halt();
  const saved = mark;
  mark = null;
  transport(saved.time, saved.playing);
}
function hooks() {
  if (!relay) return select(0, true);
  if (mark) resumeSong();
  halt();
  playing = relay = false;
  render();
}
function edition(i) {
  if (i && i !== lastCast) { previousCast = lastCast; lastCast = i; }
  if (mark && i) {
    if (i !== slot) previous = slot;
    slot = i;
    if (i !== mark.slot) reference(i);
    return;
  }
  if (slot !== i) { previous = slot; slot = i; }
  if (mark) return resumeSong();
  mix();
  render();
}
function swap(last=false) {
  if (last) edition(previous);
  else edition(slot ? 0 : lastCast);
}
function compare() {
  edition(previousCast);
}
function setVolume(value) {
  $('volume').value = value;
  if (value > 0) lastVolume = value;
  $('volume').style.setProperty('--v', value + '%');
  $('sound').toggleAttribute('hidden', !value);
  $('silent').toggleAttribute('hidden', !!value);
  $('mute').setAttribute('aria-label', value ? '음소거' : '음소거 해제');
  if (output) ramp(output.gain, value / 100, ctx.currentTime);
}

// Use one permutation for every song, spoken sample and preference in this round.
function toggleBlind() {
  if (!blind) {
    halt();
    if (mark) { parked = mark.time; mark = null; }
    playing = false;
    order = normalOrder.slice();
    for (let i = candidates.length; i > 1; i--) {
      const j = 1 + Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2**32 * i);
      [order[i],order[j]] = [order[j],order[i]];
    }
    blind = true;
    round = emptyPicks();
    slot = lastCast = 1;
    previous = previousCast = 2;
    for (const id of ['answer','votes','tally','finalTitle','final','decision']) $(id).replaceChildren();
    $('memo').value = '';
    $('extra').hidden = $('past').hidden = true;
  } else if (!revealed) {
    revealed = true;
  } else {
    lastBlind = reportText();
    if (mark) mark.slot = order[mark.slot];
    slot = order[slot]; previous = order[previous];
    lastCast = order[lastCast]; previousCast = order[previousCast];
    blind = revealed = false;
    order = normalOrder;
  }
  save(); render();
}
function vote(i) {
  picks().songs[index] = choice() === i ? null : i;
  save(); render();
}
function results() {
  const votes = picks().songs;
  $('answer').hidden = !blind;
  $('answer').textContent = !blind ? '' : masked() ? '이름을 공개하면 추가로 두 명을 고를 수 있어요.' :
    candidates.map(i => codes[i] + ' ' + displayName(i)).join('　');
  $('votes').replaceChildren();
  votes.forEach((v,i) => {
    const row = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = v ? displayName(v) : '미선택';
    row.append(two(i+1) + '　' + songs[i].title, name);
    $('votes').append(row);
  });
  $('tally').textContent = candidates.map(i => (masked() ? codes[i] : displayName(i)) + ' ' + votes.filter(x => x === i).length + '곡').join('　');
  $('extra').hidden = masked();
  $('reveal').hidden = !masked();
  $('past').hidden = blind || !lastBlind;
  if (!masked()) {
    $('finalTitle').textContent = '다온·여울과 함께할 두 명';
    $('final').replaceChildren();
    for (const i of eligible) {
      const b = document.createElement('button');
      b.id = 'final' + i;
      b.textContent = names[i];
      b.onclick = () => {
        if (final.includes(i)) final = final.filter(v => v !== i);
        else if (final.length < 2) final.push(i);
        save(); decision(); render();
      };
      $('final').append(b);
    }
    decision();
  }
  $('memo').value = picks().memo;
  save();
  if (!$('summary').open) $('summary').showModal();
}
function decision() {
  for (const i of eligible) {
    press($('final' + i),final.includes(i));
    $('final' + i).disabled = final.length === 2 && !final.includes(i);
  }
  $('decision').textContent = final.length < 2 ? '추가 ' + final.length + '/2명 선택 · 곡별 선호와 따로 반영됩니다.' :
    '다온, 여울, ' + final.map(i => names[i]).join(', ') + ' · 다시 누르면 취소됩니다.';
}
function reportText() {
  const votes = picks().songs;
  return [
    document.title + (blind ? ' · 블라인드 비교' : ''),
    blind && !masked() && candidates.map(i => codes[i] + ' ' + displayName(i)).join('　'),
    ...songs.map((s,i) => two(i+1) + ' ' + s.title + ' — ' + (votes[i] ? displayName(votes[i]) : '미선택')),
    !masked() && '기존 선택 — 다온, 여울',
    !masked() && '추가 선택 — ' + (final.map(i => names[i]).join(', ') || '미선택'),
    '청취 메모',picks().memo
  ].filter(Boolean).join('\r\n');
}
function download(previous=false) {
  const text = previous && !blind ? lastBlind : reportText();
  const url = URL.createObjectURL(new Blob(['\uFEFF',text], {type:'text/plain;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = '25차_' + room + (previous ? '_직전블라인드_' : '_') + songs.length + '곡_보컬선택_' + new Date().toISOString().replace(/[:.]/g,'-') + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function recommend(i=0) {
  if (mark) return;
  range = song().recommendations[i].slice(0, 2);
  loop = true;
  relay = false;
  transport(range[0], true);
}
function repeat() {
  if (mark) return;
  loop = !loop;
  relay = false;
  transport(loop ? range[0] : time(), loop || playing);
}
function point(edge) {
  if (mark) return;
  const t = time();
  if (!edge) {
    range[0] = Math.min(t, duration() - .25);
    if (range[1] - range[0] < .25) range[1] = Math.min(range[0] + 8, duration());
  } else {
    range[1] = Math.max(t, .25);
    if (range[1] - range[0] < .25) range[0] = Math.max(0, range[1] - 8);
  }
  if (loop || relay) {
    relay = false;
    transport(loop && edge ? range[0] : t, playing);
  } else render();
}

const rows = songs.map((s,i) => {
  const b = document.createElement('button');
  b.className = 'cut';
  b.setAttribute('aria-keyshortcuts', String(i+1));
  b.style.setProperty('--tint', s.color);
  const id = two(i + 1);
  for (const [cls, text] of [
    ['num', id], ['mini', ''], ['songTitle', s.title], ['style', s.genre],
    ['artist', ''], ['length', clock(tracks[id + 'A'].duration)], ['listen', '']
  ]) {
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text;
    b.append(span);
  }
  b.onclick = () => i !== index || relay || mark ? select(i) : toggle();
  $('playlist').append(b);
  return b;
});
const versions = [...candidates,0].map(i => {
  const c = codes[i];
  const button = document.createElement('button');
  button.setAttribute('aria-keyshortcuts', c);
  button.append(document.createElement('b'), document.createElement('span'));
  button.onclick = () => edition(i);
  $('editions').append(button);
  return button;
});
const suggestions = song().recommendations.map((_, i) => {
  const button = document.createElement('button');
  const target = document.createElement('span');
  button.append(target);
  if (!i) {
    const shortcut = document.createElement('kbd');
    shortcut.textContent = 'P';
    button.setAttribute('aria-keyshortcuts', 'P');
    button.append(shortcut);
  }
  button.append(document.createElement('small'));
  button.onclick = () => recommend(i);
  document.querySelector('.suggestions').append(button);
  return button;
});
const jumps = cueNames.map((name,i) => {
  const button = document.createElement('button');
  button.textContent = name;
  button.onclick = () => { loop = relay = false; transport(song().cues[i], true); };
  $('jumps').append(button);
  return button;
});
$('sum').textContent = songs.length + '곡 · ' + clock(songs.reduce((a,_,i) => a + tracks[two(i + 1) + 'A'].duration, 0));
const canvas = $('wave'), pen = canvas.getContext('2d');
const angle = document.querySelector('.arm');
function draw(t) {
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale);
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  pen.clearRect(0, 0, w, h);
  const x = t * w / duration(), wave = tracks[key()].wave;
  const region = cycling() ? range : relay && !mark ? [song().cues[1],song().hookEnd] : null;
  if (region) {
    const a = region[0] * w / duration(), b = region[1] * w / duration();
    pen.fillStyle = '#ffd19822';
    pen.fillRect(a, 0, b-a, h);
    pen.fillStyle = '#ffd198';
    [a,b].forEach(z => pen.fillRect(z, 0, scale, h));
  }
  const progressOnly = mark && masked();
  const bars = Math.min(wave.length, Math.floor(w / (4 * scale)));
  const spacing = w / bars;
  for (let i=0; i<bars; i++) {
    const px = i * spacing;
    const height = progressOnly ? h * .13 : Math.max(2 * scale, wave[Math.floor(i * wave.length / bars)] * h / 110);
    pen.fillStyle = px <= x ? '#ffd198' : '#7894a4';
    pen.fillRect(px, (h - height) / 2, Math.max(scale, spacing - 1.35 * scale), height);
  }
  pen.fillStyle = '#ffe5bd';
  pen.fillRect(Math.min(w - 2*scale, x), 0, 2 * scale, h);
}
let animation = 0, lastPaint = 0;
function update() {
  const t = time();
  $('seek').value = t;
  $('seek').setAttribute('aria-valuetext',clock(t,true));
  $('elapsed').textContent = clock(t,true);
  angle.style.setProperty('--angle', (t/duration()*18).toFixed(2)+'deg');
  const section = song().cues.findLastIndex(start => start <= t);
  jumps.forEach((b,i) => {
    if (b.getAttribute('aria-current') !== String(section === i)) b.setAttribute('aria-current', String(section === i));
  });
  draw(t);
}
function tick(now) {
  animation = 0;
  if (!graph) return;
  // The clock displays tenths. Keep UI paints independent of the Web Audio mixing schedule.
  if (now - lastPaint >= 100) { update(); lastPaint = now; }
  animation = requestAnimationFrame(tick);
}
function render() {
  const s = song(), concealed = masked();
  document.documentElement.style.setProperty('--album', s.color);
  document.body.classList.toggle('playing', !!graph);
  document.body.classList.toggle('speech', !!mark);
  $('title').textContent = s.title;
  $('disc').textContent = number();
  $('version').textContent = mark ? displayName(mark.slot) + ' · 대사 원음' :
    displayName(slot) + ' · ' + s.genre;
  const speechName = displayName(mark?.slot || lastCast);
  $('speak').textContent = mark ? '곡 복귀' : speechName + ' 대사';
  $('speak').title = (mark ? '듣던 곡으로 복귀' : speechName + ' 대사 원음 듣기') + ' (V)';
  press($('speak'),!!mark);
  $('playIcon').toggleAttribute('hidden', playing);
  $('pauseIcon').toggleAttribute('hidden', !playing);
  $('play').setAttribute('aria-label', playing ? '일시정지' : '재생');
  $('play').title = $('play').getAttribute('aria-label') + ' (Space)';
  $('jumps').hidden = !!mark;
  $('returnNote').hidden = !mark;
  $('returnNote').textContent = mark ? clock(mark.time,true) + '로 복귀' : '';
  $('total').textContent = mark && concealed ? '' : clock(duration(), true);
  $('seek').max = duration();
  $('notice').textContent = failure || (!buffers() ? '비교할 음원을 불러오는 중…' : '');
  $('notice').hidden = !$('notice').textContent;
  rows.forEach((b,i) => {
    b.setAttribute('aria-current', String(i === index));
    const v = picks().songs[i];
    b.querySelector('.artist').textContent = v ? '✓ ' + displayName(v) : '미선택';
  });
  jumps.forEach((b,i) => b.title = cueNames[i] + ' · ' + clock(s.cues[i], true));
  press($('hooks'),relay);
  label('hooks',relay ? '후렴 중지 ' + (index+1) + '/' + songs.length : '후렴 이어 듣기');
  versions.forEach((b,n) => {
    const i = (n+1) % codes.length;
    press(b, i === (mark?.slot ?? slot));
    const shortcut = codes[i];
    b.setAttribute('aria-keyshortcuts',shortcut);
    b.querySelector('b').textContent = shortcut;
    b.querySelector('span').textContent = concealed && i ? '샘플' : displayName(i);
    b.title = displayName(i) + ' (단축키 ' + shortcut + ')';
    b.setAttribute('aria-label',displayName(i) + ' 듣기');
  });
  label('swapEdits', codes[lastCast] + ' ↔ ' + codes[previousCast]);
  $('swapEdits').title = displayName(previousCast) + ' 전환 (Z)';
  press($('blind'), blind);
  document.body.classList.toggle('blind', blind);
  label('blind', !blind ? '블라인드 비교' : concealed ? '이름 공개' : '비교 종료');
  $('keyVersions').textContent = 'A B C D E';
  press($('all'),allSongs);
  label('all', allSongs ? '전곡 중지' : '전곡 듣기');
  $('all').title = displayName(slot) + ' · 첫 곡부터 네 곡 듣기';
  const n = picks().songs.filter(Boolean).length;
  for (const i of candidates) {
    const b = $('pick' + i);
    b.textContent = concealed ? codes[i] : displayName(i);
    b.title = displayName(i) + (choice() === i ? ' 선택 취소' : ' 선택');
    press(b,choice() === i);
  }
  $('count').textContent = n + '/' + songs.length + '곡 선택';
  $('count').setAttribute('aria-label', (choice() ? displayName(choice()) + ' 선택' : '이 곡은 미선택') + ', 총 ' + songs.length + '곡 중 ' + n + '곡 선택');
  $('results').textContent = concealed ? '기록 · 메모' : final.length ? '추가 ' + final.length + '/2명 · 메모' : '두 명 더 고르기 · 메모';
  $('hint').textContent = concealed ? 'A부터 E까지 네 곡과 대사의 순서가 같습니다. 이름 공개 후 두 명을 더 고를 수 있어요.' :
    revealed ? candidates.map(i => codes[i] + ' ' + displayName(i)).join(' · ') :
    'A–E로 보컬을 바꾸고 Z로 최근 두 명을 비교하세요. O는 원곡, V는 대사입니다.';
  suggestions.forEach((b, i) => {
    const [from, to, name] = s.recommendations[i];
    const times = clock(from,true) + '–' + clock(to,true);
    b.querySelector('span').textContent = name;
    b.querySelector('small').textContent = times;
    b.title = name + ' 구간 반복 재생 · ' + times + (i ? '' : ' (P)');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-current', String(loop && range[0] === from && range[1] === to));
    b.disabled = !!mark;
  });
  ['loopStart','loopEnd','loop'].forEach(id => $(id).disabled = !!mark);
  label('loopStart',clock(range[0],true));
  label('loopEnd',clock(range[1],true));
  label('loop',loop ? '반복 해제' : '구간 반복');
  press($('loop'),loop);
  if ($('lyricsDialog').open) showLyrics();
  update();
  if (graph && !animation) animation = requestAnimationFrame(tick);
}
function showLyrics() {
  $('lyricsTitle').textContent = song().title;
  $('lyrics').replaceChildren();
  for (const part of song().lyrics.trim().split(/\n\s*\n/)) {
    const [heading, ...lines] = part.split('\n');
    if (!lines.length) continue;
    const title = document.createElement('strong');
    title.textContent = heading.replace(/[\[\]]/g,'');
    $('lyrics').append(title, '\n' + lines.join('\n') + '\n\n');
  }
  $('lyricsDialog').scrollTop = 0;
}
$('lyricsOpen').onclick = () => { showLyrics(); $('lyricsDialog').showModal(); };
$('help').onclick = () => $('guide').showModal();
document.querySelectorAll('dialog').forEach(d => {
  d.querySelector('button').onclick = () => d.close();
});
$('blind').onclick = toggleBlind;
for (const i of candidates) {
  const b = document.createElement('button');
  b.id = 'pick' + i;
  b.onclick = () => vote(i);
  document.querySelector('.vote .row').append(b);
}
$('memo').oninput = () => { picks().memo = $('memo').value; save(); };
$('reveal').onclick = () => { toggleBlind(); results(); };
$('speak').onclick = () => reference();
$('all').onclick = () => {
  if (allSongs) {
    if (mark) resumeSong();
    allSongs = false; halt(); playing = false; render();
  } else {
    $('next').checked = true;
    select(0,false,true);
  }
};
$('next').onchange = () => { allSongs = false; render(); };
$('results').onclick = results;
$('download').onclick = () => download();
$('past').onclick = () => download(true);

$('swapEdits').onclick = compare;
$('loopStart').onclick = () => point(0);
$('loopEnd').onclick = () => point(1);
$('loop').onclick = repeat;
$('hooks').onclick = hooks;
$('play').onclick = toggle;
$('back').onclick = () => seek(time() - 5);
$('ahead').onclick = () => seek(time() + 5);
$('match').onchange = mix;
$('volume').oninput = e => setVolume(+e.target.value);
$('mute').onclick = () => setVolume(+$('volume').value ? 0 : lastVolume);
$('seek').oninput = e => seek(+e.target.value);
window.addEventListener('resize',update);
let keyboardFocus = false;
document.addEventListener('pointerdown', () => { keyboardFocus = false; });
document.addEventListener('keydown', e => {
  if (e.key === 'Tab') keyboardFocus = true;
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || document.querySelector('dialog[open]')) return;
  if (e.target instanceof HTMLInputElement && (e.key.startsWith('Arrow') || e.key === ' ' && e.target.type === 'checkbox')) return;
  if (e.key === ' ' && e.target instanceof HTMLButtonElement && keyboardFocus) return;
  if (e.repeat && !e.key.startsWith('Arrow')) { e.preventDefault(); return; }
  const shortcuts = codes.slice(1);
  if (/^[1-9]$/.test(e.key) && +e.key <= songs.length) select(+e.key - 1);
  else if (e.code.startsWith('Key') && shortcuts.includes(e.code.slice(3))) edition(codes.indexOf(e.code.slice(3)));
  else if (e.code === 'KeyZ') compare();
  else if (e.code === 'KeyO') swap(e.shiftKey);
  else if (e.code === 'KeyV') reference();
  else if (e.code === 'KeyH') hooks();
  else if (e.code === 'KeyP') recommend();
  else if (e.code === 'KeyR') repeat();
  else if (e.code === 'KeyM') $('mute').click();
  else if (e.code === 'KeyL') $('match').click();
  else if (e.code === 'BracketLeft') point(0);
  else if (e.code === 'BracketRight') point(1);
  else if (e.key === ' ') toggle();
  else if (e.key === 'ArrowLeft') $('back').click();
  else if (e.key === 'ArrowRight') $('ahead').click();
  else if (e.key === 'Escape') {
    halt(); mark = null; allSongs = relay = loop = false; transport(0, false);
  } else return;
  e.preventDefault();
});
// Read-only playback status for local and public regression tests.
window.studio = Object.freeze({status:() => ({
  index, version:masked() ? null : codes[order[slot]], slot, time:time(), duration:duration(),
  playing:!!graph, loaded:!!buffers(), reference:!!mark, returnTime:mark?.time,
  relay, loop, range:range.slice(), blind, revealed, choice:choice(), choices:picks().songs.slice(), final:masked() ? [] : final.slice(), matched:$('match').checked,
  gains:masked() ? [] : graph?.channels.map(g => g.gain.value) || [], volume:output?.gain.value, error:failure
})});
const initial = new URLSearchParams(location.search).get('blind');
if (initial === '1') {
  if (!blind) toggleBlind();
  else if (revealed) { revealed = false; save(); }
} else if (initial === '0' && blind) {
  lastBlind = reportText();
  order = normalOrder; blind = false; revealed = false; save();
}
setVolume(75);
start();
})();
