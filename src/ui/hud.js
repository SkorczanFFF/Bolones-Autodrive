import { ACTIONS, MINIGAME, TEXT } from "../config.js";
import { ICONS } from "./icons.js";
import { withKey } from "./labels.js";

/** @typedef {import("../config.js").Action} Action */
/** @typedef {import("../game/game.js").Mode} Mode */

/**
 * Hides or shows an element. Called every frame by the game, so it only touches the DOM when that
 * changes.
 *
 * @param {HTMLElement} element
 * @param {boolean} hidden
 */
function setHidden(element, hidden) {
  if (element.hidden !== hidden) element.hidden = hidden;
}

/**
 * Shows a text. Called every frame by the game, so it only touches the DOM when something changed.
 *
 * @param {HTMLElement} element
 * @param {string | null} text null hides the element
 * @returns {boolean} whether the text changed
 */
function show(element, text) {
  setHidden(element, text === null);
  if (text === null || element.textContent === text) return false;
  element.textContent = text;
  return true;
}

/**
 * Restarts a one-shot CSS animation (class "is-pop" or "is-flash"), laying the page out to do so:
 * for what changes now and then (the game over count, every frame, takes turns between two
 * animations instead: countGameOver).
 *
 * @param {HTMLElement} element
 * @param {string} className
 */
function replay(element, className) {
  element.classList.remove(className);
  void element.offsetWidth; // force reflow so the animation starts again
  element.classList.add(className);
}

/**
 * Menu, in-game HUD and game-over panel. Visibility per state lives in CSS (`body[data-state]`);
 * texts and accessible names come from config.TEXT (`data-text`, `data-label`), keycaps from
 * config.ACTIONS (`data-key`) and icons from ui/icons.js (`data-icon`). Buttons carry a
 * `data-action` and feed the same actions as the keyboard; `data-hold` buttons are held like keys.
 *
 * Touch screens (`html[data-input="touch"]`, core/device.js) get no key hints but the keys on
 * screen, held like them (style.css shows them).
 *
 * @param {Pick<ReturnType<typeof import("../core/input.js").createInput>, "dispatch" | "hold">} input
 * @param {HTMLElement} [root]
 */
export function createHud(
  { dispatch, hold },
  root = /** @type {HTMLElement} */ (document.getElementById("hud")),
) {
  const $ = (/** @type {string} */ selector) =>
    /** @type {HTMLElement} */ (root.querySelector(selector));
  const $$ = (/** @type {string} */ selector) =>
    /** @type {HTMLElement[]} */ ([...root.querySelectorAll(selector)]);
  /** A text of config.TEXT by the key an element names. @param {string} [key] */
  const textOf = (key = "") => String(/** @type {Record<string, unknown>} */ (TEXT)[key]);

  for (const element of $$("[data-text]")) element.textContent = textOf(element.dataset.text);
  for (const element of $$("[data-label]")) {
    element.setAttribute("aria-label", textOf(element.dataset.label));
  }
  for (const element of $$("[data-icon]")) {
    element.innerHTML = ICONS[/** @type {keyof typeof ICONS} */ (element.dataset.icon)];
  }
  root.style.setProperty("--crash-lock", `${MINIGAME.crash.lock}s`); // game over score and buttons
  root.style.setProperty("--crash-shake", `${MINIGAME.crash.shake}s`); // the flash lasts as long
  for (const element of $$("[data-key]")) {
    const { label = "", icon } = ACTIONS[/** @type {Action} */ (element.dataset.key)];
    if (icon) {
      element.innerHTML = ICONS[icon];
      element.setAttribute("aria-label", label);
      element.title = label;
    } else {
      element.textContent = label;
    }
  }

  /** @type {(() => void)[]} each held key's, let go */
  const letGo = [];
  for (const button of $$("button[data-hold]")) {
    const action = /** @type {Action} */ (button.dataset.hold);
    button.setAttribute("aria-label", ACTIONS[action].label ?? "");
    /** The fingers on it: it shows pressed (`is-held`) for as long as any stays. */
    const fingers = new Set();
    const show = () => button.classList.toggle("is-held", fingers.size > 0);
    button.addEventListener("pointerdown", (event) => {
      button.setPointerCapture(event.pointerId); // keeps steering while the finger slides off
      fingers.add(event.pointerId);
      show();
      hold(action, true, event.pointerId);
    });
    for (const type of /** @type {const} */ ([
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ])) {
      button.addEventListener(type, (event) => {
        fingers.delete(event.pointerId);
        show();
        hold(action, false, event.pointerId);
      });
    }
    button.addEventListener("contextmenu", (event) => event.preventDefault()); // long press
    letGo.push(() => {
      fingers.clear();
      show();
    });
  }
  // the window losing the focus lets go of every key held (core/input.js): they show so
  addEventListener("blur", () => letGo.forEach((release) => release()));

  for (const button of $$("button[data-action]")) {
    button.addEventListener("click", () => {
      button.blur(); // Enter must not "click" it again
      dispatch(/** @type {Action} */ (button.dataset.action));
    });
  }

  const countdown = $(".hud__countdown");
  const scoreboard = $(".hud__scoreboard");
  const score = $("[data-score]");
  const levels = $$("[data-level]");
  const finalScore = $("[data-final-score]");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const newBest = $(".hud__new-best");
  const finalBest = $(".hud__final-best");
  const menuBest = $(".hud__best");
  const bestValues = $$("[data-best]");
  const scoreLabel = $(".hud__scoreboard .stat--main .stat__label");
  const tally = $(".hud__tally");
  const games = $$(".hud__game");
  const driveOn = $(".hud__drive-on");
  const speed = $("[data-speed]");
  /** @type {Mode} */
  let mode = "dodge";
  /** @type {Partial<Record<Mode, number>>} as the game hands them over (setBest) */
  const records = {};
  let record = 0; // game over's: to beat
  const menuToggle = $(".hud__toggle");
  const wreck = $("[data-wreck]");
  const wreckCount = $("[data-wreck-count]");
  let tock = false; // which of the count's two animations lit the last number (countGameOver)
  wreck.parentElement?.setAttribute("title", withKey(TEXT.nextCar, "next"));

  /** The best scores: of the mode in the game and game over, of each in the menu. */
  function showBest() {
    for (const element of bestValues) show(element, String(records[mode] ?? 0));
    for (const [of, value] of Object.entries(records)) {
      for (const entry of $$(`[data-record="${of}"]`)) {
        setHidden(entry, value <= 0);
        show(/** @type {HTMLElement} */ (entry.querySelector("[data-value]")), String(value));
      }
    }
    setHidden(
      menuBest,
      Object.values(records).every((value) => value <= 0),
    );
  }

  /** @param {boolean} visible */
  function setMenuVisible(visible) {
    document.body.dataset.menu = visible ? "visible" : "hidden";
    const label = withKey(visible ? TEXT.menuHide : TEXT.menuShow, "menu");
    menuToggle.title = label;
    menuToggle.setAttribute("aria-label", label);
    menuToggle.setAttribute("aria-pressed", String(!visible));
  }
  setMenuVisible(true);

  return {
    /**
     * Hides or shows the menu or game over, all but the toggle: the scene and the scene GUI stay
     * usable. Every state starts with it shown.
     */
    toggleMenu() {
      setMenuVisible(document.body.dataset.menu === "hidden");
    },

    /** Shows what H hid. @returns {boolean} whether it was hidden */
    reveal() {
      const hidden = document.body.dataset.menu === "hidden";
      setMenuVisible(true);
      return hidden;
    },

    /** @param {import("../game/state.js").GameState} state */
    setState(state) {
      document.body.dataset.state = state;
      setMenuVisible(true);
    },

    /**
     * The car of the wreck the camera follows, of how many (game over).
     *
     * @param {string[]} labels the cars of the wreck, in the order they joined it
     * @param {number} which
     */
    setWreck(labels, which) {
      show(wreck, labels[which]);
      show(wreckCount, `${which + 1}/${labels.length}`);
    },

    /** @param {string | null} text null hides the countdown */
    setCountdown(text) {
      if (show(countdown, text)) replay(countdown, "is-pop");
    },

    /**
     * What is chosen in the list, a minigame or free ride: lit up.
     *
     * @param {Mode | "free"} chosen
     */
    setChoice(chosen) {
      for (const game of games) {
        const lit = game.dataset.action === chosen;
        game.classList.toggle("button--primary", lit);
        if (lit) game.setAttribute("aria-current", "true");
        else game.removeAttribute("aria-current"); // an empty one would read as false
      }
    },

    /**
     * The minigame's mode: what the scoreboard and game over show, the best score of which.
     *
     * @param {Mode} value
     */
    setMode(value) {
      mode = value;
      const crash = mode === "crash";
      scoreLabel.textContent = crash ? TEXT.impact : TEXT.score;
      // what only some modes have (data-modes, index.html)
      for (const element of $$("[data-modes]")) {
        setHidden(element, !(element.dataset.modes ?? "").split(" ").includes(mode));
      }
      showBest();
    },

    /**
     * @param {number | null} value null hides the scoreboard
     * @param {boolean} [pop] a count pops at every new number, a speed does not
     */
    setScore(value, pop = true) {
      setHidden(scoreboard, value === null);
      if (value !== null && show(score, String(value)) && pop) replay(score, "is-pop");
    },

    /** @param {number} value */
    setLevel(value) {
      for (const level of levels) {
        if (show(level, String(value)) && value > 1) replay(level, "is-flash");
      }
    },

    /**
     * @param {Mode} of
     * @param {number} value 0 = no record yet
     */
    setBest(of, value) {
      records[of] = value;
      showBest();
    },

    /** @param {number} best the record to beat: NEW BEST! once the score counts past it */
    showGameOver(best) {
      record = best;
      finalScore.classList.remove("is-tick", "is-tock", "is-final");
      show(finalScore, "0");
      setHidden(newBest, true);
      setHidden(finalBest, false);
    },

    /**
     * Counts the game over score up, every new number ticking (each by the other of two
     * animations, so it lights up anew without the page laid out); once there, it flashes and keeps
     * pulsing (CSS), until the score grows again (crash mode). Past the record, NEW BEST! takes
     * the record's place. Called every frame by the game once the score is in.
     *
     * @param {number} counted how far the count has got
     * @param {number} total the score
     */
    countGameOver(counted, total) {
      const shown = reducedMotion.matches ? total : Math.floor(counted);
      const { classList } = finalScore;
      if (show(finalScore, String(shown))) {
        tock = !tock;
        classList.remove("is-final");
        classList.toggle("is-tick", !tock);
        classList.toggle("is-tock", tock);
      }
      if (shown >= total && !classList.contains("is-final")) {
        classList.remove("is-tick", "is-tock");
        classList.add("is-final");
      }
      setHidden(newBest, shown <= record);
      setHidden(finalBest, shown > record); // the record is this score
    },

    /** The Bolones' speedometer, km/h. @param {number} value */
    setSpeed(value) {
      show(speed, String(value));
    },

    /**
     * The hint to drive the wreck on, while its engine runs (game over); on a touch screen, the
     * arrows and the pedals.
     *
     * @param {boolean} running
     */
    setDriveOn(running) {
      setHidden(driveOn, !running);
      root.toggleAttribute("data-drive-on", running);
    },

    /**
     * What the crash wrecked (crash mode's game over).
     *
     * @param {import("../game/minigame.js").Damage} damage
     */
    setDamage({ kJ, parts, posts, others }) {
      const { crush, parts: off, posts: hit } = TEXT.tally;
      const items = [`${TEXT.cars} ×${others}`, `${crush} ${kJ} kJ`];
      if (parts) items.push(`${off} ${parts}`);
      if (posts) items.push(`${hit} ${posts}`);
      show(tally, items.join(" · "));
    },
  };
}
