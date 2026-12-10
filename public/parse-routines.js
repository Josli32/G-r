'use strict';
// Tolkar en inklistrad veckolista till rutiner. Används av appen (Admin → Importera) och av testerna.
//
//   Måndag:
//   Tempa leverans.
//   Specialstäd:
//   Kylar under stekbord. (Lämna tomma över natten)
//
// - En rad med en veckodag ("Måndag", "Tisdag.", "Fredag :" – eller på engelska "Monday") börjar en ny dag.
// - "Varje dag:" / "Dagligen:" ger rutiner som gäller alla dagar.
// - En rad som slutar med kolon ("Specialstäd:") – eller ordet Specialstäd ensamt – byter zon.
//   Rader före första zonrubriken under en dag hamnar i standardzonen (Veckorutiner).
// - Text inom parentes blir instruktion.
// - Samma rutin (samma namn och zon) på flera dagar blir en rutin med flera veckodagar.
(function (root) {
  const DAYS = [['sön', 0], ['mån', 1], ['tis', 2], ['ons', 3], ['tor', 4], ['fre', 5], ['lör', 6]];
  const DAY_RE = /^(mån|tis|ons|tors?|fre|lör|sön)(dag|dagar|dagen)?$/;
  const EN_DAYS = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };
  const dayOf = (w) => {
    w = String(w).toLowerCase();
    for (const x of [w, w.replace(/s$/, '')]) if (Object.hasOwn(EN_DAYS, x)) return EN_DAYS[x]; // engelska: Monday, Mon, Mondays
    const m = w.match(DAY_RE); return m ? DAYS.find(([p]) => m[1].startsWith(p))[1] : null;
  };
  const head = (line) => line.replace(/[\s:.]+$/, '');
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  function parseRoutines(text, opts) {
    const base = (opts && opts.defaultZone) || 'Veckorutiner';
    const out = new Map(), ignored = [];
    let day = null, zone = base;
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.replace(/\s+/g, ' ').trim().replace(/^[-–•*·]\s*/, '');
      if (!line) continue;
      const h = head(line), hl = h.toLowerCase();

      // Ny dag: raden är bara en veckodag, eller slutar med "… Måndag :" (t.ex. en inledande mening).
      let d = dayOf(hl);
      if (d === null && /:\s*$/.test(line)) d = dayOf(hl.split(' ').pop());
      if (d !== null) { day = d; zone = base; continue; }
      if (/^(varje dag|dagligen|alla dagar|every day|daily|each day)$/.test(hl)) { day = 'daily'; zone = base; continue; }

      // Ny zon
      if (/^(specialstäd|special cleaning|deep cleaning)$/.test(hl) || (/:\s*$/.test(line) && !line.includes('(') && h.length <= 40)) { zone = cap(h) || base; continue; }

      if (day === null) { ignored.push(line); continue; }

      // Rutin
      const notes = [];
      let title = line.replace(/\(([^)]*)\)/g, (_, n) => { if (n.trim()) notes.push(n.trim()); return ' '; })
        .replace(/\s+/g, ' ').trim().replace(/[\s.,;:]+$/, '');
      if (!title) continue;
      title = cap(title).slice(0, 80);
      const key = (title + '|' + zone).toLowerCase();
      let t = out.get(key);
      if (!t) { t = { title, zone, freq: 'weekly', days: [], how: '' }; out.set(key, t); }
      if (day === 'daily') t.freq = 'daily'; else if (!t.days.includes(day)) t.days.push(day);
      for (const n of notes) if (!t.how.split('\n').includes(n)) t.how = t.how ? t.how + '\n' + n : n;
    }
    const tasks = [...out.values()].map((t) => {
      const days = t.days.slice().sort((a, b) => (a + 6) % 7 - (b + 6) % 7);
      const daily = t.freq === 'daily' || days.length === 7;
      return { title: t.title, zone: t.zone, freq: daily ? 'daily' : 'weekly', days: daily ? [] : days, how: t.how };
    });
    return { tasks, ignored };
  }

  if (typeof module === 'object' && module.exports) module.exports = { parseRoutines };
  else root.parseRoutines = parseRoutines;
})(this);
