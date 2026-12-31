// 🧠 THE BRAIN: this file makes the game work.

const APP_VERSION = "1.1";
const QUESTIONS_PER_PLAYER = 10;
const MAX_PLAYERS = 6;
const CHARACTERS = ["🦄", "🐶", "🐱", "🐼", "🦊", "🐸", "🦋", "🐙"];
const SAVE_KEY = "sparkleQuizSave"; // the name of our box in local storage

// ---------- Saving and loading ----------
function loadSave() {
  const fresh = { best: {}, stickers: [], albums: [], sound: true, players: [] };
  try {
    return Object.assign(fresh, JSON.parse(localStorage.getItem(SAVE_KEY)));
  } catch (error) {
    return fresh;
  }
}

function storeSave() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch (error) {
    // Some private browsing modes can't save. The game still works!
  }
}

let save = loadSave();
let game = null;
let setup = null; // used while choosing players

// ---------- Helpers ----------
const byId = (id) => document.getElementById(id);

function showScreen(name) {
  document.querySelectorAll(".screen").forEach((screen) => {
    screen.hidden = screen.id !== name;
  });
  window.scrollTo(0, 0);
}

// Mix up a list, like shuffling cards
function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function makeButton(text, onClick, className) {
  const button = document.createElement("button");
  button.textContent = text;
  if (className) button.className = className;
  button.addEventListener("click", onClick);
  return button;
}

// ---------- Sounds and confetti ----------
let audio = null;

function beep(notes) {
  if (!save.sound) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
    notes.forEach((pitch, i) => {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const start = audio.currentTime + i * 0.12;
      tone.frequency.value = pitch;
      volume.gain.setValueAtTime(0.15, start);
      volume.gain.exponentialRampToValueAtTime(0.001, start + 0.2);
      tone.connect(volume).connect(audio.destination);
      tone.start(start);
      tone.stop(start + 0.2);
    });
  } catch (error) {
    // No sound on this device. That's okay!
  }
}

function confetti(pieces) {
  const colors = ["#ffd54a", "#ff6fb5", "#5ad1ff", "#8dff8a", "#ffffff"];
  for (let i = 0; i < pieces; i++) {
    const piece = document.createElement("div");
    piece.className = "confetti";
    piece.style.left = Math.random() * 100 + "vw";
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = Math.random() * 0.4 + "s";
    document.body.appendChild(piece);
    setTimeout(() => piece.remove(), 2500);
  }
}

// ---------- Home screen ----------
function showHome() {
  const box = byId("show-buttons");
  box.textContent = "";
  const choices = SHOWS.concat({ id: "mix", name: "Mix it all!", emoji: "🌈" });
  choices.forEach((show) => {
    let label = show.emoji + " " + show.name;
    if (save.best[show.id] !== undefined) label += " (best: " + save.best[show.id] + " ⭐)";
    box.appendChild(makeButton(label, () => askHowMany(show.id)));
  });
  byId("sound-button").textContent = save.sound ? "🔊 Sound on" : "🔇 Sound off";
  showScreen("home");
}

// ---------- Choosing players ----------
function askHowMany(showId) {
  const box = byId("count-buttons");
  box.textContent = "";
  for (let n = 1; n <= MAX_PLAYERS; n++) {
    box.appendChild(makeButton(String(n), () => {
      setup = { showId: showId, count: n, players: [] };
      askWho(0);
    }));
  }
  showScreen("count");
}

// Ask one player for their name and character
function askWho(index) {
  const old = setup.players[index] || save.players[index] || {};
  const taken = setup.players.slice(0, index).map((player) => player.character);
  let character = old.character;
  if (!character || taken.includes(character)) {
    character = CHARACTERS.find((c) => !taken.includes(c));
  }
  setup.index = index;
  chooseLevel(old.level);

  byId("who-title").textContent = "Player " + (index + 1) + " of " + setup.count;
  byId("name-input").value = old.name || "";
  byId("name-input").placeholder = "Type your name";
  byId("who-next-button").textContent =
    index === setup.count - 1 ? "Start the quiz! 🚀" : "Next player ➡️";

  const grid = byId("character-grid");
  grid.textContent = "";
  CHARACTERS.forEach((c) => {
    const button = makeButton(c, () => {
      grid.querySelectorAll("button").forEach((b) => b.classList.remove("chosen"));
      button.classList.add("chosen");
    });
    button.disabled = taken.includes(c);
    if (c === character) button.classList.add("chosen");
    grid.appendChild(button);
  });
  checkWho();
  showScreen("who");
}

// "Do you watch Disney a lot?" decides how hard the questions are
function chooseLevel(level) {
  setup.level = level;
  byId("level-expert").classList.toggle("picked", level === "expert");
  byId("level-easy").classList.toggle("picked", level === "easy");
  checkWho();
}

// Each name has its own section in the sticker book.
// "Sophia" and "sophia" are the same person.
function findAlbum(name) {
  return save.albums.find((album) => album.name.toLowerCase() === name.toLowerCase());
}

// The player needs a name (not already taken) and an answer before going on
function checkWho() {
  const name = byId("name-input").value.trim();
  const taken = setup.players.slice(0, setup.index)
    .some((p) => p.name.toLowerCase() === name.toLowerCase());
  let hint = "";
  if (!name) hint = "Type your name to get your sticker section.";
  else if (taken) hint = "Someone already picked that name!";
  else if (findAlbum(name)) hint = "Welcome back, " + findAlbum(name).name + "! 👋";
  else hint = "✨ New sticker section for " + name + "!";
  byId("name-hint").textContent = hint;
  byId("who-next-button").disabled = !setup.level || !name || taken;
}

// Remember what was typed and picked on this screen
function keepPlayer() {
  setup.players[setup.index] = {
    name: byId("name-input").value.trim(),
    character: byId("character-grid").querySelector(".chosen").textContent,
    level: setup.level
  };
}

// ---------- Playing ----------
function startGame(showId, players) {
  const shows = SHOWS.filter((show) => showId === "mix" || show.id === showId);
  const pile = (list, badge) => shows.flatMap((show) =>
    show[list].map((q) => [show.emoji + " " + show.name + badge, ...q]));
  const pools = { easy: pile("questions", ""), expert: pile("expert", " · 🤓 Expert") };
  const decks = { easy: [], expert: [] };

  // Expert players get half expert and half regular questions, mixed up.
  const half = QUESTIONS_PER_PLAYER / 2;
  const plans = players.map((player) => shuffle(
    Array.from({ length: QUESTIONS_PER_PLAYER }, (_, i) =>
      player.level === "expert" && i < half ? "expert" : "easy")));

  // Deal one question at a time from the right pile.
  // A pile is only reshuffled after every question in it has been used.
  const questions = [];
  for (let i = 0; i < players.length * QUESTIONS_PER_PLAYER; i++) {
    const level = plans[i % players.length][Math.floor(i / players.length)];
    if (decks[level].length === 0) decks[level] = shuffle(pools[level]);
    questions.push(decks[level].pop());
  }

  game = {
    showId: showId,
    players: players.map((p) => ({ name: p.name, character: p.character, level: p.level, score: 0 })),
    questions: questions,
    number: 0
  };
  showQuestion();
  showScreen("quiz");
}

// Whose turn is it? Players go 1, 2, 3, 1, 2, 3...
function currentPlayer() {
  return game.players[game.number % game.players.length];
}

const label = (player) => player.character + " " + player.name;

function showQuestion() {
  const [showName, question, rightAnswer, ...wrongAnswers] = game.questions[game.number];
  const player = currentPlayer();
  const round = Math.floor(game.number / game.players.length) + 1;
  byId("turn").textContent = label(player) + "'s turn!";
  byId("show-name").textContent = showName;
  byId("question").textContent = question;
  byId("counter").textContent = "Question " + round + " of " + QUESTIONS_PER_PLAYER;
  byId("score").textContent = "⭐ " + player.score;
  byId("feedback").textContent = "";
  byId("next-button").hidden = true;
  window.scrollTo(0, 0);

  const box = byId("answers");
  box.textContent = "";
  shuffle([rightAnswer, ...wrongAnswers]).forEach((answer) => {
    box.appendChild(makeButton(answer, (event) => checkAnswer(event.currentTarget, rightAnswer)));
  });
}

function checkAnswer(picked, rightAnswer) {
  byId("answers").querySelectorAll("button").forEach((button) => {
    button.disabled = true;
    if (button.textContent === rightAnswer) button.classList.add("right");
  });

  const player = currentPlayer();
  if (picked.textContent === rightAnswer) {
    player.score++;
    byId("feedback").textContent = "🎉 Yes! You got it!";
    beep([523, 659, 784]);
    confetti(30);
  } else {
    picked.classList.add("wrong");
    byId("feedback").textContent = "Oops! It was " + rightAnswer + ".";
    beep([220, 180]);
  }

  byId("score").textContent = "⭐ " + player.score;
  const next = byId("next-button");
  const following = game.players[(game.number + 1) % game.players.length];
  if (game.number === game.questions.length - 1) next.textContent = "See the score 🏆";
  else if (game.players.length > 1) next.textContent = "Pass to " + label(following) + " ➡️";
  else next.textContent = "Next ➡️";
  next.hidden = false;
}

function nextQuestion() {
  game.number++;
  if (game.number < game.questions.length) {
    showQuestion();
  } else {
    showResults();
  }
}

// ---------- Results ----------
function showResults() {
  const ranked = game.players.slice().sort((a, b) => b.score - a.score);
  const score = ranked[0].score; // the top score
  const winners = ranked.filter((p) => p.score === score);
  const solo = ranked.length === 1;
  const total = QUESTIONS_PER_PLAYER;
  const oldBest = save.best[game.showId];
  const newBest = oldBest === undefined || score > oldBest;
  if (newBest) save.best[game.showId] = score;

  storeSave();

  if (solo) {
    byId("result-emoji").textContent = score === total ? "🏆" : score >= 6 ? "🌟" : "💪";
    byId("result-title").textContent =
      score === total ? "PERFECT!" : score >= 6 ? "Great job!" : "Good try!";
    byId("result-score").textContent =
      label(ranked[0]) + ", you got " + score + " out of " + total + " stars.";
  } else {
    byId("result-emoji").textContent = winners.map((p) => p.character).join(" ");
    byId("result-title").textContent =
      winners.length > 1 ? "It's a tie!" : winners[0].name + " wins!";
    byId("result-score").textContent =
      ranked.map((p) => label(p) + ": " + p.score + " ⭐").join("\n");
  }
  byId("result-best").textContent = newBest
    ? "🎊 That's a new best score!"
    : "The best score is " + oldBest + ". Can you beat it?";

  // Everyone who got at least one right picks a sticker, one player at a time
  offerStickers(game.players.filter((p) => p.score >= 1), []);

  showScreen("results");
  if (score >= 6 || !solo) {
    confetti(80);
    beep([523, 659, 784, 1047]);
  }
}

// Each player taps one sticker for their own section
function offerStickers(waiting, added) {
  const card = byId("new-sticker");
  card.textContent = "";
  const message = document.createElement("p");
  card.appendChild(message);

  // Skip anyone whose section is already full
  const next = waiting.find((p) => findAlbum(p.name).stickers.length < STICKERS.length);
  byId("result-buttons").hidden = Boolean(next); // pick first!

  if (!next) {
    if (added.length) message.textContent = "Added to the sticker book: " + added.join(", ");
    else if (game.players.some((p) => p.score >= 1)) message.textContent = "Your section is full! 👑";
    else message.textContent = "Get 1 or more right to win a sticker!";
    return;
  }

  const album = findAlbum(next.name);
  message.textContent = label(next) + ", pick a sticker for your section!";

  const grid = document.createElement("div");
  grid.className = "sticker-picker";
  STICKERS.filter((s) => !album.stickers.includes(s)).forEach((sticker) => {
    grid.appendChild(makeButton(sticker, () => {
      album.stickers.push(sticker);
      storeSave();
      beep([784, 1047]);
      offerStickers(waiting.slice(waiting.indexOf(next) + 1), added.concat(next.name + " " + sticker));
    }));
  });
  card.appendChild(grid);
}

// ---------- Sticker book ----------
function showBook() {
  const box = byId("book-sections");
  box.textContent = "";

  const sections = save.albums.map((a) => ({
    title: a.character + " " + a.name,
    stickers: a.stickers
  }));
  // Stickers won before the book had sections
  if (save.stickers.length) sections.push({ title: "📦 Old stickers", stickers: save.stickers });

  if (!sections.length) box.textContent = "Play a game to make your first section!";

  sections.forEach((section) => {
    const card = document.createElement("div");
    card.className = "card";
    const title = document.createElement("h2");
    title.textContent = section.title + " (" + section.stickers.length + ")";
    const grid = document.createElement("div");
    grid.className = "sticker-grid";
    section.stickers.forEach((sticker) => {
      const spot = document.createElement("div");
      spot.className = "sticker";
      spot.textContent = sticker;
      grid.appendChild(spot);
    });
    card.append(title, grid);
    box.appendChild(card);
  });
  showScreen("book");
}

// ---------- Buttons ----------
byId("next-button").addEventListener("click", nextQuestion);
byId("quit-button").addEventListener("click", showHome);
byId("home-button").addEventListener("click", showHome);
byId("book-home-button").addEventListener("click", showHome);
byId("book-button").addEventListener("click", showBook);
byId("again-button").addEventListener("click", () => startGame(game.showId, game.players));
byId("count-back-button").addEventListener("click", showHome);
byId("name-input").addEventListener("input", checkWho);
byId("level-expert").addEventListener("click", () => chooseLevel("expert"));
byId("level-easy").addEventListener("click", () => chooseLevel("easy"));

byId("who-next-button").addEventListener("click", () => {
  keepPlayer();
  if (setup.index < setup.count - 1) {
    askWho(setup.index + 1);
    return;
  }
  save.players = setup.players.concat(save.players.slice(setup.count));
  setup.players.forEach((player) => {
    const album = findAlbum(player.name);
    if (album) album.character = player.character;
    else save.albums.push({ name: player.name, character: player.character, stickers: [] });
  });
  storeSave();
  startGame(setup.showId, setup.players);
});

byId("who-back-button").addEventListener("click", () => {
  keepPlayer();
  if (setup.index > 0) askWho(setup.index - 1);
  else askHowMany(setup.showId);
});

byId("sound-button").addEventListener("click", () => {
  save.sound = !save.sound;
  storeSave();
  showHome();
  beep([659, 784]);
});

byId("reset-button").addEventListener("click", () => {
  if (confirm("Erase all scores and EVERYONE's stickers?")) {
    save = { best: {}, stickers: [], albums: [], sound: save.sound, players: [] };
    storeSave();
    showBook();
  }
});

// ---------- Ideas for Scott ----------
const IDEA_KEY = "sparkleQuizIdea"; // keeps an unsent idea safe
const ideaText = byId("idea-text");

// The button only works when there is something to send
function checkIdea() {
  byId("idea-send").disabled = !ideaText.value.trim();
}

function keepIdea() {
  try {
    localStorage.setItem(IDEA_KEY, ideaText.value);
  } catch (error) {
    // Can't save on this device. Sending still works.
  }
}

byId("idea-button").addEventListener("click", () => {
  try {
    ideaText.value = localStorage.getItem(IDEA_KEY) || "";
  } catch (error) {
    // Can't read saved ideas. Start with what is in the box.
  }
  byId("idea-status").textContent = "";
  checkIdea();
  byId("idea-dialog").showModal();
});

byId("idea-close").addEventListener("click", () => byId("idea-dialog").close());

ideaText.addEventListener("input", () => {
  keepIdea();
  checkIdea();
});

byId("idea-send").addEventListener("click", async () => {
  const status = byId("idea-status");
  byId("idea-send").disabled = true;
  ideaText.readOnly = true;
  status.textContent = "Sending… ✈️";
  try {
    const response = await fetch("../api/ideas.php?action=send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: ideaText.value.trim(), version: APP_VERSION })
    });
    // A "checking your browser" page is not JSON, so it counts as not sent
    if (!(await response.json()).ok) throw new Error("not sent");
    ideaText.value = "";
    keepIdea();
    status.textContent = "🎉 Yay! Scott got your idea!";
    confetti(30);
  } catch (error) {
    status.textContent = "😕 It didn't send. Your idea is saved, so try again later.";
  }
  ideaText.readOnly = false;
  checkIdea();
});

byId("app-version").textContent = "v" + APP_VERSION;

showHome();

// Lets the game work with no internet after the first visit (needs https)
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
