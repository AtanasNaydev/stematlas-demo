// Demo only: grades a test in the browser, because the static demo has no server.
// The right answers are in the page (#demo-answers), written by tools/demo/build_demo.py.
const answers = JSON.parse(document.getElementById('demo-answers').textContent);
const form = document.querySelector('.exam form');

if (form) {
    form.addEventListener('submit', event => {
        event.preventDefault();
        const fieldsets = [...form.querySelectorAll('fieldset')];
        const unanswered = fieldsets.filter(f => !f.querySelector('input:checked'));
        form.querySelector('[role=alert]')?.remove();
        if (unanswered.length) {
            const alert = document.createElement('p');
            alert.setAttribute('role', 'alert');
            alert.className = 'wrong';
            alert.textContent = 'Избери по един отговор на всеки въпрос.';
            form.prepend(alert);
            unanswered[0].scrollIntoView({ block: 'center' });
            return;
        }

        let score = 0;
        for (const fieldset of fieldsets) {
            const choice = fieldset.querySelector('input:checked');
            const question = answers[choice.name.slice(1)];
            const isRight = Number(choice.value) === question.right;
            if (isRight) score++;
            fieldset.querySelectorAll('input').forEach(input => input.disabled = true);
            const verdict = document.createElement('strong');
            verdict.className = isRight ? 'right' : 'wrong';
            verdict.textContent = isRight ? '✓ Вярно' : '× Грешно';
            fieldset.append(verdict);
            if (!isRight) {
                const right = fieldset.querySelector('input[value="' + question.right + '"]').parentElement;
                const note = document.createElement('p');
                note.textContent = 'Верен отговор — ' + right.textContent.trim();
                fieldset.append(note);
            }
            if (question.explanation) {
                const explanation = document.createElement('p');
                explanation.className = 'explanation';
                explanation.textContent = question.explanation;
                fieldset.append(explanation);
            }
        }

        const result = document.createElement('section');
        result.className = 'result';
        const heading = document.createElement('h2');
        heading.textContent = 'Резултат · ' + score + ' от ' + fieldsets.length + ' точки ('
            + Math.round(100 * score / fieldsets.length) + '%)';
        const again = document.createElement('a');
        again.href = location.pathname;
        again.textContent = 'Реши отново';
        result.append(heading, again);
        form.before(result);
        form.querySelector('button').remove();
        result.scrollIntoView();
    });
}
