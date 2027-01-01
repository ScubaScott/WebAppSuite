// Movies sharing v1.0: a movie or several as text, through the phone's share menu, a text message, email or copy.
const MovieShare = (function () {
  'use strict';
  const { el, button } = MovieApp;

  /**
   * A card of ways to send some text. makeText(notes) returns the message; the notes switch appears only when there
   * are notes, and always starts off.
   */
  function card(heading, title, makeText, hasNotes) {
    const status = el('p', { class: 'muted', role: 'status' });
    const notes = el('input', { type: 'checkbox' });
    const text = () => makeText(notes.checked);
    const open = href => { const a = el('a', { href }); document.body.appendChild(a); a.click(); a.remove(); };
    return el('section', { class: 'card' },
      el('h3', { text: heading }),
      hasNotes ? el('label', { class: 'check' }, notes, 'Include my notes') : '',
      el('div', { class: 'toolbar' },
        navigator.share ? button('Share…', () => navigator.share({ title, text: text() }).catch(() => {}), 'btn--primary') : '',
        button('Text message', () => open('sms:?&body=' + encodeURIComponent(text()))),
        button('Email', () => open('mailto:?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(text()))),
        button('Copy', async () => {
          try { await navigator.clipboard.writeText(text()); status.textContent = 'Copied.'; } catch (e) { status.textContent = 'This browser would not copy it.'; }
        })),
      status);
  }

  return { card };
})();
