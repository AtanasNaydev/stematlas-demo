// Demo only: the glossary search runs in the browser, because the static demo has no server.
// It reads ?query=…&systemId=… like the real page and hides the cards that do not match.
const params = new URLSearchParams(location.search);
const query = (params.get('query') ?? '').trim().toLowerCase();
const select = document.querySelector('select[name=systemId]');
const input = document.querySelector('input[name=query]');
input.value = params.get('query') ?? '';
select.value = params.get('systemId') ?? '';
const systemName = select.value ? select.selectedOptions[0].textContent.trim() : '';

if (query || systemName) {
    for (const card of document.querySelectorAll('.tiles > section')) {
        const system = card.querySelector('small')?.textContent.trim() ?? '';
        const matches = (!query || card.textContent.toLowerCase().includes(query))
            && (!systemName || system === systemName);
        card.hidden = !matches;
    }
    for (const heading of document.querySelectorAll('.study > h2')) {
        const tiles = heading.nextElementSibling;
        if (!tiles?.classList.contains('tiles')) continue;
        const shown = tiles.querySelectorAll(':scope > section:not([hidden])').length;
        heading.textContent = heading.textContent.replace(/·\s*\d+/, '· ' + shown);
        heading.hidden = tiles.hidden = shown === 0;
    }
}
