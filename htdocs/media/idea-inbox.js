// Idea Inbox: shows the admin a notice on the launcher when Sophia has sent ideas,
// and lists them in a dialog. Ideas come from api/ideas.php.
(function () {
    const APP_VERSION = '1.0';
    const API = './api/ideas.php';

    const notice = document.getElementById('ideaNotice');
    const dialog = document.getElementById('ideaDialog');
    const list = document.getElementById('ideaList');
    if (!notice || !dialog || !list || !window.SuiteProfile) return;

    let ideas = [];

    // Calls the API with the signed-in admin's session token
    async function call(url, body) {
        const headers = { 'Authorization': 'Bearer ' + SuiteProfile.getUser().token };
        const options = { headers, cache: 'no-store' };
        if (body) {
            options.method = 'POST';
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify({ ...body, token: SuiteProfile.getUser().token });
        }
        const response = await fetch(url, options);
        if (!response.ok) throw new Error('Idea inbox request failed: ' + response.status);
        return response.json();
    }

    // Draws the notice and the dialog list from the loaded ideas
    function render() {
        notice.hidden = ideas.length === 0;
        notice.textContent = '💌 Sophia sent you ' +
            (ideas.length === 1 ? 'a new idea!' : ideas.length + ' new ideas!');

        list.textContent = '';
        ideas.forEach(idea => {
            const item = document.createElement('li');

            const message = document.createElement('p');
            message.className = 'idea-message';
            message.textContent = idea.message;

            // Server times are UTC
            const sent = new Date(idea.created_at.replace(' ', 'T') + 'Z').toLocaleString();
            const details = document.createElement('p');
            details.className = 'idea-details';
            details.textContent = 'Sent ' + sent + ' from version ' + idea.app_version;

            const done = document.createElement('button');
            done.type = 'button';
            done.className = 'tiles-btn idea-done';
            done.textContent = 'Mark done';
            done.addEventListener('click', async () => {
                done.disabled = true;
                try {
                    await call(API + '?action=done', { id: idea.id });
                    ideas = ideas.filter(other => other !== idea);
                    render();
                    if (!ideas.length) dialog.close();
                } catch (err) {
                    done.disabled = false;
                    done.textContent = 'Try again';
                }
            });

            item.append(message, details, done);
            list.appendChild(item);
        });
    }

    // Loads the ideas for an admin; everyone else sees nothing
    async function refresh() {
        if (!SuiteProfile.isAdmin()) {
            ideas = [];
        } else {
            try {
                ideas = (await call(API)).ideas;
            } catch (err) {
                return; // Offline or server error: keep what is on screen
            }
        }
        render();
    }

    notice.addEventListener('click', () => dialog.showModal());
    document.getElementById('ideaClose').addEventListener('click', () => dialog.close());
    window.addEventListener('suite-access-changed', refresh);
    // Returning to the app checks for new ideas
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    refresh();
})();
