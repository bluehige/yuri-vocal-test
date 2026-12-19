'use strict';
(() => {
const $ = id => document.getElementById(id);
const {songs, tracks} = JSON.parse($('config').textContent);
const voteEndpoint = 'https://yuri-vocal-results.grand-jay-6132.chatgpt.site/api/vote';
const tokenKey = 'yuri-vocal-test.participant';
const codes = ['A', 'C', 'E'];
const names = ['원곡', '다온', '여울'];
const aliases = ['', 'X', 'Y'];
const normalOrder = [0, 1, 2];
const candidates = [1, 2];
const emptyPicks = () => ({songs:songs.map(() => null), final:null});
const regular = emptyPicks();
let round;
const cueNames = ['처음부터', '첫 후렴', '2절', '브리지', '마지막 후렴'];
const two = x => String(x).padStart(2, '0');
function clock(t, tenths=false) {
  const n = tenths ? Math.round(t * 10) : Math.floor(t) * 10;
  return Math.floor(n / 600) + ':' + two(Math.floor(n / 10) % 60) + (tenths ? '.' + n % 10 : '');
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const press = (button, on) => button.setAttribute('aria-pressed', String(on));
const label = (id, txt) => $(id).querySelector('span').textContent = txt;

let index = 0, slot = 1, previous = 2, lastCast = 1;
let order = normalOrder, blind = false, revealed = false;
const picks = () => blind ? round : regular;
const choice = () => picks().songs[index];
const sampleName = i => '샘플 ' + aliases[i];
const displayName = i => masked() ? sampleName(i) : names[order[i]];
const other = i => i === 1 ? 2 : 1;
let loop = false, relay = false, range = songs[index].recommendations[0].slice(0, 2);
let parked = 0, playing = false, mark = null, lastVolume = 75;
const song = () => songs[index];
const number = () => two(index + 1);
const voiceKey = () => order[mark.slot] === 1 ? 'daon' : 'yeoul';
const key = () => mark ? voiceKey() : number() + 'A';
const duration = () => tracks[key()].duration;
const endTime = () => relay && !mark ? song().hookEnd : duration();
const cycling = () => loop && !mark;
const masked = () => blind && !revealed;

// One clock, three simultaneously scheduled sources, independent channel gains.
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
  failure = '음원을 열 수 없어요. 연결을 확인하고 재생을 다시 누르세요. 문제가 계속되면 최신 Chrome이나 Safari에서 열어 주세요.';
  console.error(error);
  render();
}
// Fetch only one song at a time. All three editions share a single audio clock.
let progress = null;
function loadingText() {
  if (!progress || !progress.size) return '음원을 준비하고 있어요…';
  const pct = Math.min(100,Math.floor(100 * progress.bytes / progress.size));
  return pct < 100 ? '음원 불러오는 중 · ' + pct + '%' : '재생 준비 중…';
}
async function fetchAudio(id, job) {
  const item = tracks[id];
  const response = await fetch(item.file, {signal:job.controller.signal, credentials:'omit', referrerPolicy:'no-referrer'});
  if (!response.ok) throw new Error('Audio HTTP ' + response.status);
  if (!response.body || !response.body.getReader) {
    const bytes = await response.arrayBuffer();
    job.bytes += bytes.byteLength;
    return bytes;
  }
  const reader=response.body.getReader(), data=new Uint8Array(item.bytes);
  let offset=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    if (offset+value.length>data.length) throw Error('Audio size mismatch');
    data.set(value,offset);
    offset+=value.length;
    job.bytes+=value.length;
    if (pending===job) $('notice').textContent=loadingText();
  }
  if(offset!==data.length) throw Error('Incomplete audio');
  return data.buffer;
}
async function decode(id,job) {
  const bytes = await fetchAudio(id,job);
  if (bytes.byteLength!==tracks[id].bytes) throw Error('Audio size mismatch');
  if (job.controller.signal.aborted) throw new DOMException('Aborted','AbortError');
  const buffer=await ctx.decodeAudioData(bytes);
  if (Math.abs(buffer.duration-tracks[id].duration)>.015) throw Error('Unexpected duration');
  return buffer;
}
function buffers() {
  if (mark) return speech.has(voiceKey()) ? [speech.get(voiceKey())] : null;
  return bank?.id===index ? bank.buffers : null;
}
async function prepare() {
  const id=index, voice=mark ? voiceKey() : null;
  if (pending && (pending.id!==id || pending.voice!==voice)) {
    pending.controller.abort();
    pending=progress=null;
  }
  if (pending || buffers()) return;
  const keys=voice ? [voice] : codes.map(c=>number()+c);
  const job={id,voice,controller:new AbortController(),bytes:0,
             size:keys.reduce((n,k)=>n+tracks[k].bytes,0)};
  pending=progress=job;
  const timeout=setTimeout(()=>job.controller.abort(),60000);
  try {
    initAudio(playing);
    const decoded=await Promise.all(keys.map(k=>decode(k,job)));
    if (pending!==job) return;
    if (voice) speech.set(voice,decoded[0]);
    else bank={id,buffers:decoded};
  } catch (error) {
    if (pending===job) {
      job.controller.abort();
      reportError(error);
    }
  } finally {
    clearTimeout(timeout);
    if (pending===job) {
      pending=progress=null;
      if (!failure) start();
    }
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
  if (pending && (pending.id!==index || pending.voice!==(mark ? voiceKey() : null))) {
    pending.controller.abort();
    pending=progress=null;
  }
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
    if (index < songs.length - 1 && (relay || $('next').checked)) return select(index + 1, relay);
    playing = relay = false;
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
function select(i, hooks=false) {
  halt();
  if (index !== i) bank = null;
  mark = null;
  loop = false;
  relay = hooks;
  index = i;
  range = song().recommendations[0].slice(0, 2);
  transport(hooks ? song().cues[1] : /*intro*/0, true);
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
  if (slot !== i) { previous = slot; slot = i; }
  if (i) lastCast = i;
  if (mark) return resumeSong();
  mix();
  render();
}
function swap(last=false) {
  if (last) edition(previous);
  else if (!blind) edition(slot ? 0 : lastCast);
}
function compare() {
  if (mark) reference(other(mark.slot));
  else edition(other(lastCast));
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

// The same shuffled order stays in force across songs until the listener
// asks for a new round. All switches, labels and shortcuts refer to slots.
function shuffle() {
  // With two candidates, forcing a different order would disclose both identities.
  halt();
  if (mark) { parked = mark.time; mark = null; }
  playing = false;
  order = crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? [0,2,1] : normalOrder;
  blind = true;
  round = emptyPicks();
  revealed = false;
  slot = lastCast = 1;
  previous = 2;
  for (const id of ['answer','votes','tally','final1','final2','decision']) $(id).replaceChildren();
  start();
}
function toggleBlind() {
  if (!blind) return shuffle();
  if (masked() && round.songs.some(Boolean)) return results();
  if (mark) mark.slot = order[mark.slot];
  slot = order[slot];
  previous = order[previous];
  lastCast = order[lastCast];
  blind = revealed = false;
  round = null;
  order = normalOrder;
  render();
}
function vote(i) {
  picks().songs[index] = choice() === i ? null : i;
  render();
}
function results() {
  if (masked() && !round.songs.some(Boolean)) return;
  if (blind) revealed = true;
  render();
  const votes = picks().songs;
  $('answer').hidden = !blind;
  $('answer').textContent = blind ? candidates.map(i => sampleName(i) + ' = ' + displayName(i)).join('　·　') : '';
  $('votes').replaceChildren();
  votes.forEach((v,i) => {
    const row = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = v ? displayName(v) : '미선택';
    row.append(two(i+1) + '　' + songs[i].title, name);
    $('votes').append(row);
  });
  $('tally').textContent = candidates.map(i => displayName(i) + ' ' + votes.filter(x => x === i).length + '곡').join('　·　');
  $('expiry').textContent = blind ? '비교 종료나 다시 섞기는 제출한 응답에 영향을 주지 않아요.' :
    '탭을 닫거나 새로고침하면 입력 중인 내용은 사라집니다.';
  $('feedback').value=picks().note || '';
  decision();
  $('summary').showModal();
  $('summary').scrollTop=0;
}
function decision() {
  clearMessage();
  const final = picks().final;
  for (const i of candidates) {
    $('final' + i).textContent = displayName(i);
    press($('final' + i), final === i);
  }
  $('decision').textContent = final ? '최종 선택은 ' + displayName(final) + '입니다. 다시 누르면 취소됩니다.' :
    '곡별 선택과 별개로 최종 보컬을 고를 수 있어요.';
  updateSubmission();
}

// Keep only an anonymous participant ID across visits. Drafts stay in this tab.
let saving = false, saved = '', failed = '', problem = '';
function participant() {
  const id = localStorage.getItem(tokenKey);
  if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return id;
  const fresh = crypto.randomUUID();
  localStorage.setItem(tokenKey, fresh);
  return fresh;
}
function ballot() {
  // Slots 1 and 2 are shuffled in blind mode. Only send the revealed voice codes.
  const code = i => i ? codes[order[i]] : null;
  return {
    mode: blind ? 'blind' : 'regular',
    choices: picks().songs.map(code),
    final: code(picks().final),
    comment: $('feedback').value.trim()
  };
}
function updateSubmission() {
  const button = $('submitVote');
  const current = JSON.stringify(ballot());
  const empty = masked() || !(picks().final || picks().songs.some(Boolean));
  const done = current === saved, retry = current === failed;
  let returning = false;
  try { returning = !!localStorage.getItem(tokenKey); } catch { /* Explain on submit. */ }
  $('feedback').readOnly = saving;
  for (const i of candidates) $('final' + i).disabled = saving;
  button.disabled = saving || empty || done;
  button.classList.toggle('saved', done);
  button.setAttribute('aria-busy', String(saving));
  button.textContent = saving ? '제출 중…' : done ? '제출 완료' : retry ? '다시 제출' :
    returning ? '수정 제출' : '결과 제출';
  $('submitNote').classList.toggle('error', retry && !saving);
  $('submitNote').textContent = saving ? '접수를 확인하고 있어요.' :
    empty ? '한 곡 이상 또는 최종 보컬을 선택해 주세요.' :
    done ? '결과를 집계에 반영했어요. 참여해 주셔서 감사합니다.' :
    retry ? problem : returning && !saved ? '이 브라우저에서 이전에 입력한 내용은 불러오지 않아요.' : '';
}
async function submitVote() {
  if (saving || masked() || !($('summary').open && (picks().final || picks().songs.some(Boolean)))) return;
  const vote = ballot(), current = JSON.stringify(vote);
  if (current === saved) return;
  saving = true;
  updateSubmission();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let token;
  try {
    // Serialize first-time ID creation when two tabs submit together.
    token = navigator.locks ? await navigator.locks.request(tokenKey, participant) : participant();
    const response = await fetch(voteEndpoint, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      headers: {'Content-Type': 'text/plain;charset=UTF-8'},
      body: JSON.stringify({token, ...vote}), signal: controller.signal
    });
    if (response.status !== 200 || (await response.json()).ok !== true) throw new Error('Unconfirmed');
    saved = current;
    failed = '';
  } catch {
    saved = '';
    failed = current;
    problem = token ? '접수를 확인하지 못했어요. 다시 제출하거나 결과를 파일로 보관해 주세요.' :
      '익명 번호를 저장할 수 없어요. 브라우저에서 사이트 데이터 저장을 허용한 뒤 다시 제출해 주세요.';
  } finally {
    clearTimeout(timeout);
    saving = false;
    if ($('summary').open) updateSubmission();
  }
}
$('submitVote').onclick = submitVote;

function clearMessage() {
  $('resultNote').textContent='';
  $('manualCopy').hidden=true;
}
function resultText() {
  const selection = picks(), note = $('feedback').value.trim();
  return [
    '오늘부터 프로듀서 · 유리 보컬 테스트' + (blind ? ' (블라인드)' : ''),
    blind ? $('answer').textContent : '',
    ...songs.map((s,i) => two(i+1)+' '+s.title+' — '+(selection.songs[i] ? displayName(selection.songs[i]) : '미선택')),
    $('tally').textContent,
    '최종 보컬 — ' + (selection.final ? displayName(selection.final) : '미선택'),
    note && '한 줄 의견 — '+note
  ].filter(Boolean).join('\r\n');
}
async function copyResult() {
  const result=resultText();
  clearMessage();
  try {
    await navigator.clipboard.writeText(result);
    $('resultNote').textContent='결과를 복사했어요.';
  } catch {
    const field=$('manualCopy');
    field.hidden=false;
    field.value=result;
    field.focus(); field.select();
    $('resultNote').textContent='아래 내용을 직접 복사해 주세요.';
  }
}
async function shareResult() {
  clearMessage();
  try { await navigator.share({text:resultText()}); }
  catch (error) { if (error.name!=='AbortError') await copyResult(); }
}
function download() {
  const url=URL.createObjectURL(new Blob(['\uFEFF',resultText()],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;
  link.download='유리_보컬선택_'+new Date().toISOString().replace(/[:.]/g,'-')+'.txt';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
$('copy').onclick=copyResult;
$('share').hidden=typeof navigator.share!=='function';
$('share').onclick=shareResult;
$('feedback').addEventListener('input',()=>{
  picks().note=$('feedback').value;
  clearMessage();
  updateSubmission();
});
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
const versions = codes.map((c,i) => {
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
  $('how').textContent=concealed ? '샘플 X와 Y를 번갈아 듣고 곡마다 골라주세요. 네 곡을 듣는 동안 두 목소리의 순서는 같아요.' :
    '같은 구간에서 두 보컬을 바꿔 듣고, 곡마다 마음에 드는 쪽을 선택하세요.';
  document.documentElement.style.setProperty('--album', s.color);
  document.body.classList.toggle('playing', !!graph);
  document.body.classList.toggle('speech', !!mark);
  $('title').textContent = s.title;
  $('disc').textContent = number();
  $('version').textContent = mark ? displayName(mark.slot) + ' · 대사 원음' :
    displayName(slot) + ' · ' + s.genre;
  for (const i of candidates) {
    const ref = $('ref' + i), active = mark?.slot === i;
    ref.textContent = active ? '곡 복귀' : (concealed ? aliases[i] : displayName(i)) + ' 대사';
    ref.title = active ? '듣던 곡으로 돌아가기' : displayName(i) + ' 대사 원음 듣기';
    press(ref, active);
  }
  $('playIcon').toggleAttribute('hidden', playing);
  $('pauseIcon').toggleAttribute('hidden', !playing);
  $('play').setAttribute('aria-label', playing ? '일시정지' : '재생');
  $('play').title = $('play').getAttribute('aria-label') + ' (Space)';
  $('jumps').hidden = !!mark;
  $('returnNote').hidden = !mark;
  $('returnNote').textContent = mark ? clock(mark.time,true) + '로 복귀' : '';
  $('total').textContent = clock(duration(), true);
  $('seek').max = duration();
  $('notice').textContent = failure || (!buffers() ? loadingText() : '');
  $('notice').hidden = !$('notice').textContent;
  rows.forEach((b,i) => {
    b.setAttribute('aria-current', String(i === index));
    const v = picks().songs[i];
    b.querySelector('.artist').textContent = v ? '✓ ' + displayName(v) : '미선택';
  });
  jumps.forEach((b,i) => b.title = cueNames[i] + ' · ' + clock(s.cues[i], true));
  press($('hooks'),relay);
  label('hooks',relay ? '후렴 중지 ' + (index+1) + '/' + songs.length : '후렴 이어 듣기');
  versions.forEach((b,i) => {
    b.hidden = !i && blind;
    press(b, i === slot);
    const shortcut = blind ? aliases[i] : codes[i];
    b.setAttribute('aria-keyshortcuts',shortcut);
    b.querySelector('b').textContent = shortcut;
    b.querySelector('span').textContent = concealed ? '샘플' : displayName(i);
    b.title = displayName(i) + ' (단축키 ' + shortcut + ')';
    b.setAttribute('aria-label',displayName(i) + ' 듣기');
  });
  $('swap').hidden = blind;
  label('swap', 'A ↔ ' + (blind ? '' : codes[lastCast]));
  label('swapEdits', blind ? 'X ↔ Y' : 'C ↔ E');
  $('swapEdits').title = displayName(other(mark?.slot || lastCast)) + ' 전환 (Z)';
  $('swap').title = '원곡과 선택한 가창 전환 (O) · 직전 버전과 전환 (Shift + O)';
  press($('blind'), blind);
  document.body.classList.toggle('blind', blind);
  label('blind', blind ? (concealed && round.songs.some(Boolean) ? '이름 공개' : '비교 종료') : '블라인드 비교');
  $('keyOriginal').hidden = blind;
  $('keyVersions').textContent = blind ? 'X Y' : 'A C E';
  const n = picks().songs.filter(Boolean).length;
  for (const i of candidates) {
    const b = $('pick' + i);
    b.textContent = displayName(i);
    b.title = displayName(i) + (choice() === i ? ' 선택 취소' : ' 선택');
    press(b,choice() === i);
  }
  $('count').textContent = n + '/' + songs.length + '곡 선택';
  $('count').setAttribute('aria-label', (choice() ? displayName(choice()) + ' 선택' : '이 곡은 미선택') + ', 총 ' + songs.length + '곡 중 ' + n + '곡 선택');
  $('results').textContent = concealed ? '결과 보기' : '선택 결과';
  $('results').disabled = concealed && !n;
  $('again').hidden = !revealed;
  $('hint').textContent = concealed ? '네 곡과 대사의 X·Y 순서는 같습니다. 한 곡만 골라도 이름을 볼 수 있어요.' :
    revealed ? candidates.map(i => aliases[i] + '는 ' + displayName(i)).join(' · ') :
    'Z로 두 보컬을 바꾸고 O로 원곡과 비교하세요. 최종 보컬은 선택 결과에서 고를 수 있어요.';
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
  $('ref' + i).onclick = () => reference(i);
  $('pick' + i).onclick = () => vote(i);
  $('final' + i).onclick = () => {
    picks().final = picks().final === i ? null : i;
    decision();
  };
}
$('results').onclick = results;
$('download').onclick = download;
$('again').onclick = shuffle;
$('swap').onclick = () => swap();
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
  const shortcuts = blind ? aliases : codes;
  if (/^[1-9]$/.test(e.key) && +e.key <= songs.length) select(+e.key - 1);
  else if (e.code.startsWith('Key') && shortcuts.includes(e.code.slice(3))) edition(shortcuts.indexOf(e.code.slice(3)));
  else if (e.code === 'KeyZ') compare();
  else if (e.code === 'KeyO') swap(e.shiftKey);
  else if (e.code === 'KeyD') reference();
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
    halt(); mark = null; relay = loop = false; transport(0, false);
  } else return;
  e.preventDefault();
});
// Read-only snapshot for playback checks.
window.studio = Object.freeze({status:() => ({
  index, version:masked() ? null : codes[order[slot]], slot, time:time(), duration:duration(),
  playing:!!graph, loaded:!!buffers(), reference:!!mark, returnTime:mark?.time,
  relay, loop, range:range.slice(), blind, revealed, choice:choice(), choices:picks().songs.slice(), final:picks().final, matched:$('match').checked,
  gains:masked() ? [] : graph?.channels.map(g => g.gain.value) || [], volume:output?.gain.value, error:failure
})});
let snackTimer;
$('invite').onclick=async () => {
  const url=new URL('./',location.href);
  url.searchParams.set('blind','1');
  const fallback=$('linkFallback');
  fallback.hidden=true;
  try {
    await navigator.clipboard.writeText(url.href);
    $('linkMessage').textContent='블라인드 테스트 링크를 복사했어요.';
  } catch {
    fallback.value=url.href;
    fallback.hidden=false;
    fallback.focus(); fallback.select();
    $('linkMessage').textContent='주소를 선택했어요. 복사해 주세요.';
  }
  clearTimeout(snackTimer);
  snackTimer=setTimeout(()=>$('linkMessage').textContent='',3500);
};
setVolume(75);
if (new URLSearchParams(location.search).get('blind')==='1') shuffle();
else start();
})();
