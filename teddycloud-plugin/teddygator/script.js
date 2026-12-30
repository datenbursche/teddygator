// Opens TeddyGator from the menu of TeddyCloud. Asks once per browser where it lives.
(() => {
  "use strict";
  // Optional: the address for every browser, for example "http://192.168.178.20:8099". Empty: ask on the first visit.
  const PRESET = "";
  const KEY = "teddygator.address";
  const PAUSE = 1200; // ms in which "Change address" can still be pressed
  const PATIENCE = 5000; // ms until TeddyGator counts as silent

  const texts = {
    en: {
      opening: "TeddyGator is opening …", change: "Change address", retry: "Try again", anyway: "Open anyway",
      silent: "I cannot find TeddyGator",
      silentText: (url) => `Nothing that looks like TeddyGator answers at ${url}. Is it running, and is the address right?`,
      setup: "Where does TeddyGator live?",
      setupText: "Enter the address you use to open TeddyGator. This browser remembers it, so I only ask once.",
      address: "Address of TeddyGator", save: "Save and open",
      wrong: "That is not an address I can open. It looks like this: http://192.168.178.20:8099",
    },
    de: {
      opening: "TeddyGator öffnet sich …", change: "Adresse ändern", retry: "Noch einmal versuchen", anyway: "Trotzdem öffnen",
      silent: "Ich finde TeddyGator nicht",
      silentText: (url) => `Unter ${url} antwortet nichts, was nach TeddyGator aussieht. Läuft es, und stimmt die Adresse?`,
      setup: "Wo wohnt TeddyGator?",
      setupText: "Gib die Adresse ein, unter der du TeddyGator öffnest. Dieser Browser merkt sie sich, ich frage also nur einmal.",
      address: "Adresse von TeddyGator", save: "Speichern und öffnen",
      wrong: "Diese Adresse kann ich nicht öffnen. So sieht eine aus: http://192.168.178.20:8099",
    },
  };

  const $ = (id) => document.getElementById(id);
  const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

  // TeddyCloud keeps its language in the browser, with a login once per user.
  const language = () => {
    try {
      const found = new Set(Object.keys(localStorage).filter((key) => /(^|:)i18nextLng$/.test(key)).map(read));
      if (found.size === 1) return [...found][0];
    } catch { /* storage is blocked */ }
    return read("i18nextLng") || navigator.language || "en";
  };
  const lang = /^de/i.test(language()) ? "de" : "en";
  const t = texts[lang];
  document.documentElement.lang = lang;
  for (const element of document.querySelectorAll("[data-t]")) element.textContent = t[element.dataset.t];

  // Light or dark like the page around this frame. The first background that is not transparent decides.
  const theme = () => {
    try {
      for (let element = window.frameElement; element; element = element.parentElement) {
        const [r, g, b, alpha = 1] = (parent.getComputedStyle(element).backgroundColor.match(/[\d.]+/g) || []).map(Number);
        if (b !== undefined && alpha > 0) return 0.299 * r + 0.587 * g + 0.114 * b < 128 ? "dark" : "light";
      }
    } catch { /* not inside TeddyCloud */ }
    return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  };
  const paint = () => { document.documentElement.dataset.theme = theme(); };
  paint();
  setInterval(paint, 1500);

  // "nas:8099" is enough. Only the front part of an address counts, and only http and https.
  const clean = (text) => {
    const value = (text || "").trim();
    if (!value) return null;
    try {
      const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `http://${value}`);
      return /^https?:$/.test(url.protocol) ? `${url.origin}/` : null;
    } catch { return null; }
  };

  // The logo of TeddyGator tells whether it lives there. Other pages have none at this place.
  const lives = (url) => new Promise((done) => {
    const image = new Image(), timer = setTimeout(() => done(false), PATIENCE);
    image.onload = () => { clearTimeout(timer); done(true); };
    image.onerror = () => { clearTimeout(timer); done(false); };
    image.src = `${url}assets/logo/logo.svg?${Date.now()}`;
  });

  let address = clean(read(KEY)) || clean(PRESET), round = 0;
  const show = (id) => { for (const part of ["opening", "silent", "setup"]) $(part).hidden = part !== id; };
  // Takes the place of this page in the history, so "back" leads to TeddyCloud and not straight here again.
  const go = () => { try { window.top.location.replace(address); } catch { location.href = address; } };
  const remember = () => { try { localStorage.setItem(KEY, address); } catch { /* storage is blocked: ask again next time */ } };

  const open = async () => {
    const mine = ++round;
    $("where").textContent = address.slice(0, -1);
    show("opening");
    const [found] = await Promise.all([lives(address), new Promise((done) => setTimeout(done, PAUSE))]);
    if (mine !== round) return;
    if (found) { remember(); go(); return; }
    $("silentText").textContent = t.silentText(address.slice(0, -1));
    show("silent");
  };
  const setup = () => {
    round++;
    $("address").value = address?.slice(0, -1) || `http://${location.hostname}:8099`;
    $("error").hidden = true;
    show("setup");
    $("address").focus();
  };

  const actions = { change: setup, retry: open, anyway: () => { remember(); go(); } };
  for (const button of document.querySelectorAll("[data-do]")) button.addEventListener("click", actions[button.dataset.do]);
  $("setup").addEventListener("submit", (event) => {
    event.preventDefault();
    const url = clean($("address").value);
    $("error").textContent = t.wrong;
    $("error").hidden = !!url;
    if (!url) { $("address").focus(); return; }
    address = url;
    open();
  });

  // Coming back with the "back" button can show this page as it was left.
  addEventListener("pageshow", (event) => { if (event.persisted) address ? open() : setup(); });
  address ? open() : setup();
})();
