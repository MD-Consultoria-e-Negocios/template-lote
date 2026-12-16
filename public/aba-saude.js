// ============================================================
// ABA SAUDE: qualidade dos senders e dos templates (so leitura)
// Arquivo: public/aba-saude.js (carregado no fim do index.html)
// Cria sozinho o botao "Saude" nas abas, a tela e o estilo dela.
// Para mudar a aba no futuro, e so trocar este arquivo e fazer rebuild.
// ============================================================
(function () {
    // ---- 1) Estilo da aba ----
    const style = document.createElement('style');
    style.textContent = `
        .health-badge { display: inline-block; min-width: 82px; text-align: center; padding: 3px 10px; border-radius: var(--radius-pill); font-size: 12px; font-weight: 800; letter-spacing: .04em; }
        .health-high    { background: rgba(28, 166, 76, .15);  color: var(--positive); }
        .health-medium  { background: rgba(255, 196, 0, .22);  color: #9A6B00; }
        .health-low     { background: rgba(214, 40, 57, .15);  color: var(--danger); }
        .health-unknown { background: var(--surface-muted);    color: var(--text-secondary); }
        [data-bs-theme="dark"] .health-medium { color: var(--accent); }
        .health-alert td { background: rgba(214, 40, 57, .06); }
        .health-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; }
        .health-kpis .kpi { cursor: pointer; text-align: left; transition: border-color .15s var(--ease); }
        .health-kpis .kpi:hover { border-color: var(--brand-bright); }
        .health-kpis .kpi.is-filter { border-color: var(--brand-bright); box-shadow: 0 0 0 2px var(--focus); }
        @media (max-width: 900px) { .health-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .health-row-selected td { outline: 2px solid var(--brand-bright); outline-offset: -2px; }
        .health-filters { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr auto; gap: 12px; align-items: end; }
        @media (max-width: 900px) { .health-filters { grid-template-columns: 1fr 1fr; } }
        .health-count { font-size: 13px; font-weight: 700; color: var(--text-secondary); white-space: nowrap; }
    `;
    document.head.appendChild(style);

    // ---- 2) Cria o botao da aba e a tela, no mesmo padrao das outras ----
    const nav = document.querySelector('.app-tabs');
    const reportsSection = document.getElementById('view-reports');
    if (!nav || !reportsSection || document.getElementById('view-health')) return;

    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'app-tab';
    tabBtn.setAttribute('role', 'tab');
    tabBtn.setAttribute('aria-selected', 'false');
    tabBtn.setAttribute('aria-controls', 'view-health');
    tabBtn.dataset.view = 'health';
    tabBtn.innerHTML = '<span class="bi bi-heart-pulse"></span>Saúde';
    nav.appendChild(tabBtn);

    const section = document.createElement('section');
    section.id = 'view-health';
    section.setAttribute('role', 'tabpanel');
    section.hidden = true;
    section.innerHTML = `
        <div class="card mb-4">
            <div class="card-header justify-content-between flex-wrap">
                <span class="d-flex align-items-center gap-2"><span class="bi bi-heart-pulse"></span>Saúde dos senders (qualidade na Meta, via Infobip)</span>
                <button type="button" class="btn btn-primary btn-sm d-flex align-items-center gap-2" id="btnHealthRefresh">
                    <span class="bi bi-arrow-clockwise"></span>Verificar agora
                </button>
            </div>
            <div class="card-body">
                <div class="health-kpis mb-3" id="healthKpis"></div>
                <div class="health-filters mb-2">
                    <div>
                        <label class="form-label" for="healthSearch">Buscar</label>
                        <input type="search" class="form-control" id="healthSearch" placeholder="Número ou nome (ex: 2638, 95507, Inbursa)" autocomplete="off">
                    </div>
                    <div>
                        <label class="form-label" for="healthFilterQuality">Qualidade</label>
                        <select class="form-select" id="healthFilterQuality">
                            <option value="">Todas</option>
                            <option value="HIGH">Alta</option>
                            <option value="MEDIUM">Média</option>
                            <option value="LOW">Baixa</option>
                            <option value="UNKNOWN">Sem nota</option>
                        </select>
                    </div>
                    <div>
                        <label class="form-label" for="healthFilterStatus">Status</label>
                        <select class="form-select" id="healthFilterStatus"><option value="">Todos</option></select>
                    </div>
                    <div>
                        <label class="form-label" for="healthFilterLimit">Limite / 24h</label>
                        <select class="form-select" id="healthFilterLimit"><option value="">Todos</option></select>
                    </div>
                    <div class="d-flex flex-column align-items-end gap-1">
                        <span class="health-count" id="healthCount"></span>
                        <button type="button" class="btn btn-outline-brand btn-sm" id="btnHealthClear">Limpar filtros</button>
                    </div>
                </div>
                <div class="form-text" id="healthInfo">Clique em "Verificar agora". Usa a conta Infobip em uso (bloco acima) e os senders da aba Templates.</div>
                <div class="report-status" id="healthStatus" hidden></div>
            </div>
            <div class="table-responsive report-table-wrap">
                <table class="table report-table mb-0">
                    <thead><tr><th>Sender</th><th>Qualidade</th><th>Status</th><th>Limite / 24h</th><th>Mudou na Meta em</th><th></th></tr></thead>
                    <tbody id="healthSenders"><tr><td colspan="6" class="report-empty">Ainda não verificado.</td></tr></tbody>
                </table>
            </div>
        </div>
        <div class="card mb-4" id="healthTplCard" hidden>
            <div class="card-header justify-content-between flex-wrap">
                <span class="d-flex align-items-center gap-2"><span class="bi bi-ui-checks-grid"></span><span id="healthTplTitle">Templates</span></span>
                <label class="d-flex align-items-center gap-2 header-note"><input type="checkbox" id="healthTplOnlyAlerts"> Só os com alerta</label>
            </div>
            <div class="table-responsive report-table-wrap">
                <table class="table report-table mb-0">
                    <thead><tr><th>Template</th><th>Idioma</th><th>Categoria</th><th>Status</th><th>Qualidade</th><th>Atualizado</th></tr></thead>
                    <tbody id="healthTemplates"></tbody>
                </table>
            </div>
            <div class="card-footer form-text m-0">SEM NOTA = a Meta ainda não deu nota (pouco envio). Pausado ou desativado = a Meta parou o template por bloqueios e denúncias.</div>
        </div>`;
    reportsSection.after(section);

    // ---- 3) Liga a aba no mesmo esquema das outras (showView ja existe no index.html) ----
    // (o showView antigo nao conhece este botao novo, entao acendemos ele aqui)
    function setHealthActive(on) {
        if (on) showView('health');
        section.hidden = !on;
        tabBtn.classList.toggle('is-active', on);
        tabBtn.setAttribute('aria-selected', String(on));
    }
    document.querySelectorAll('.app-tab').forEach(tab => tab.addEventListener('click', () => setHealthActive(tab.dataset.view === 'health')));
    try { if (sessionStorage.getItem('activeView') === 'health') setHealthActive(true); } catch (e) {}

    // ---- 4) Funcoes de apoio ----
    const QUALITY_ORDER = { LOW: 0, MEDIUM: 1, UNKNOWN: 2, HIGH: 3 };
    const QUALITY_LABEL = { HIGH: 'ALTA', MEDIUM: 'MÉDIA', LOW: 'BAIXA', UNKNOWN: 'SEM NOTA' };
    const LIMIT_ORDER = ['LIMIT_NA', 'LIMIT_250', 'LIMIT_2K', 'LIMIT_10K', 'LIMIT_100K', 'UNLIMITED'];
    const LIMIT_LABEL = { LIMIT_NA: 'sem limite definido', LIMIT_250: '250', LIMIT_2K: '2 mil', LIMIT_10K: '10 mil', LIMIT_100K: '100 mil', UNLIMITED: 'ilimitado' };
    const TPL_BAD_STATUS = ['REJECTED', 'FLAGGED', 'FIRST_PAUSED', 'SECOND_PAUSED', 'DISABLED', 'PENDING_DELETION', 'DELETED', 'ARCHIVED'];
    const $ = id => document.getElementById(id);

    function healthHeaders() {
        const apiKey = $('internalApiKey')?.value || '';
        return { ...(apiKey ? { 'x-api-key': apiKey } : {}), ...infobipHeaders() };
    }
    function cell(text, cls) { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text ?? ''; return td; }
    function emptyRow(tbody, text) { const tr = document.createElement('tr'); const td = cell(text, 'report-empty'); td.colSpan = 6; tr.appendChild(td); tbody.appendChild(tr); }
    function qualityOf(r) { return QUALITY_LABEL[r] ? r : 'UNKNOWN'; }
    function badge(quality) {
        const q = qualityOf(quality);
        const td = document.createElement('td');
        const span = document.createElement('span');
        span.className = `health-badge health-${q.toLowerCase()}`;
        span.textContent = QUALITY_LABEL[q];
        td.appendChild(span);
        return td;
    }
    function fmtDate(iso) {
        if (!iso) return '-';
        const d = new Date(iso);
        return isNaN(d) ? String(iso) : d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
    }
    function setHealthStatus(message, kind) {
        const box = $('healthStatus');
        box.hidden = !message;
        box.classList.toggle('is-error', kind === 'error');
        box.textContent = message || '';
    }
    function sendersList() { return typeof allSendersData !== 'undefined' && Array.isArray(allSendersData) ? allSendersData : []; }
    function senderName(phone) {
        const s = sendersList().find(x => String(x.phoneNumber || '').replace(/\D+/g, '') === phone);
        return s && s.displayName && s.displayName !== phone ? s.displayName : '';
    }
    function fillSelect(select, values, labelOf) {
        const current = select.value;
        select.replaceChildren();
        const all = document.createElement('option'); all.value = ''; all.textContent = select.id === 'healthFilterStatus' ? 'Todos' : 'Todos';
        select.appendChild(all);
        values.forEach(([value, label]) => {
            const opt = document.createElement('option'); opt.value = value; opt.textContent = label;
            select.appendChild(opt);
        });
        if ([...select.options].some(o => o.value === current)) select.value = current;
    }

    // ---- 5) Busca na Infobip ----
    let healthRows = [];      // tudo que veio da ultima verificacao
    let selectedSender = '';
    async function loadHealth() {
        const btn = $('btnHealthRefresh');
        btn.disabled = true;
        setHealthStatus('Consultando a Infobip...', 'loading');
        try {
            const phones = sendersList().map(s => String(s.phoneNumber || '').replace(/\D+/g, '')).filter(Boolean);
            const qs = phones.length ? `?senders=${phones.join(',')}` : '';
            const res = await fetch(`/api/health/senders${qs}`, { headers: healthHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error || data));
            healthRows = (data.results || []).map(r => ({ ...r, qualityRating: qualityOf(r.qualityRating), name: senderName(r.sender) }));
            healthRows.sort((a, b) => {
                const aBad = a.status !== 'CONNECTED' ? 0 : 1, bBad = b.status !== 'CONNECTED' ? 0 : 1;
                if (aBad !== bBad) return aBad - bBad;
                return (QUALITY_ORDER[a.qualityRating] ?? 2) - (QUALITY_ORDER[b.qualityRating] ?? 2);
            });
            buildFilterOptions();
            renderKpis();
            renderHealth();
            const falhas = (data.errors || []).length;
            setHealthStatus(falhas ? `${falhas} bloco(s) com erro na Infobip. Veja o log abaixo.` : '', falhas ? 'error' : '');
            (data.errors || []).forEach(e => log(`Saúde: erro em ${e.senders.join(', ')} (${e.status || '?'}): ${JSON.stringify(e.error)}`, 'error'));
            $('healthInfo').textContent = data.message || `Verificado em ${fmtDate(data.checkedAt)}. A Infobip só repassa o que a Meta informa; a nota muda com bloqueios e denúncias dos últimos dias.`;
        } catch (e) {
            setHealthStatus(`Erro ao consultar: ${e.message}`, 'error');
        } finally {
            btn.disabled = false;
        }
    }

    // ---- 6) Filtros: busca, qualidade, status e limite ----
    function buildFilterOptions() {
        const statuses = [...new Set(healthRows.map(r => r.status || 'UNKNOWN'))].sort();
        const countOf = fn => healthRows.filter(fn).length;
        fillSelect($('healthFilterStatus'), [
            ['__ON', `Só conectados (${countOf(r => r.status === 'CONNECTED')})`],
            ['__OFF', `Só fora do ar (${countOf(r => r.status !== 'CONNECTED')})`],
            ...statuses.map(s => [s, `${s} (${countOf(r => (r.status || 'UNKNOWN') === s)})`]),
        ]);
        const limits = [...new Set(healthRows.map(r => r.currentLimit || 'LIMIT_NA'))]
            .sort((a, b) => LIMIT_ORDER.indexOf(a) - LIMIT_ORDER.indexOf(b));
        fillSelect($('healthFilterLimit'), limits.map(l => [l, `${LIMIT_LABEL[l] || l} (${countOf(r => (r.currentLimit || 'LIMIT_NA') === l)})`]));
    }
    function passesFilters(r) {
        const q = $('healthSearch').value.trim().toLowerCase();
        const qDigits = q.replace(/\D+/g, '');
        if (q) {
            const byNumber = qDigits && r.sender.includes(qDigits);
            const byName = r.name && r.name.toLowerCase().includes(q);
            if (!byNumber && !byName) return false;
        }
        const quality = $('healthFilterQuality').value;
        if (quality && r.qualityRating !== quality) return false;
        const status = $('healthFilterStatus').value;
        if (status === '__ON' && r.status !== 'CONNECTED') return false;
        if (status === '__OFF' && r.status === 'CONNECTED') return false;
        if (status && !status.startsWith('__') && (r.status || 'UNKNOWN') !== status) return false;
        const limit = $('healthFilterLimit').value;
        if (limit && (r.currentLimit || 'LIMIT_NA') !== limit) return false;
        return true;
    }
    function clearFilters() {
        $('healthSearch').value = '';
        $('healthFilterQuality').value = '';
        $('healthFilterStatus').value = '';
        $('healthFilterLimit').value = '';
        renderHealth();
    }

    // ---- 7) Quadros do topo (clicar filtra) ----
    function renderKpis() {
        const count = q => healthRows.filter(r => r.qualityRating === q).length;
        const off = healthRows.filter(r => r.status !== 'CONNECTED').length;
        const kpis = [
            ['Senders', healthRows.length, 'bi-broadcast', false, { quality: '', status: '' }],
            ['Alta', count('HIGH'), 'bi-check-circle', false, { quality: 'HIGH', status: '' }],
            ['Média', count('MEDIUM'), 'bi-exclamation-circle', count('MEDIUM') > 0, { quality: 'MEDIUM', status: '' }],
            ['Baixa', count('LOW'), 'bi-x-octagon', count('LOW') > 0, { quality: 'LOW', status: '' }],
            ['Fora do ar', off, 'bi-plug', off > 0, { quality: '', status: '__OFF' }],
        ];
        const box = $('healthKpis');
        box.replaceChildren();
        kpis.forEach(([label, value, icon, critical, filter]) => {
            const div = document.createElement('button');
            div.type = 'button';
            div.className = 'kpi' + (critical ? ' is-critical' : '');
            div.dataset.quality = filter.quality;
            div.dataset.status = filter.status;
            div.title = 'Clique para filtrar a tabela';
            div.innerHTML = `<div class="kpi-label"><span class="bi ${icon}"></span></div><div class="kpi-value"></div>`;
            div.querySelector('.kpi-label').append(label);
            div.querySelector('.kpi-value').textContent = value;
            div.addEventListener('click', () => {
                $('healthFilterQuality').value = filter.quality;
                $('healthFilterStatus').value = filter.status;
                if (!filter.quality && !filter.status) { $('healthSearch').value = ''; $('healthFilterLimit').value = ''; }
                renderHealth();
            });
            box.appendChild(div);
        });
    }
    function markActiveKpi() {
        const q = $('healthFilterQuality').value, s = $('healthFilterStatus').value;
        document.querySelectorAll('#healthKpis .kpi').forEach(k => {
            const isAll = !k.dataset.quality && !k.dataset.status;
            k.classList.toggle('is-filter', !isAll && k.dataset.quality === q && k.dataset.status === s);
        });
    }

    // ---- 8) Tabela de senders ----
    function renderHealth() {
        markActiveKpi();
        const tbody = $('healthSenders');
        tbody.replaceChildren();
        const rows = healthRows.filter(passesFilters);
        $('healthCount').textContent = healthRows.length ? `Mostrando ${rows.length} de ${healthRows.length}` : '';
        if (!healthRows.length) { emptyRow(tbody, 'Ainda não verificado.'); return; }
        if (!rows.length) { emptyRow(tbody, 'Nenhum sender com esses filtros.'); return; }
        rows.forEach(r => {
            const tr = document.createElement('tr');
            if (r.status !== 'CONNECTED' || r.qualityRating === 'LOW') tr.classList.add('health-alert');
            if (r.sender === selectedSender) tr.classList.add('health-row-selected');
            tr.appendChild(cell(r.name ? `${r.name} (${r.sender})` : r.sender));
            tr.appendChild(badge(r.qualityRating));
            tr.appendChild(cell(r.status));
            tr.appendChild(cell(LIMIT_LABEL[r.currentLimit] || r.currentLimit || '-'));
            tr.appendChild(cell(fmtDate(r.lastUpdated)));
            const td = document.createElement('td');
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn btn-outline-brand btn-sm';
            b.textContent = 'Templates';
            b.addEventListener('click', () => {
                selectedSender = r.sender;
                tbody.querySelectorAll('tr').forEach(x => x.classList.remove('health-row-selected'));
                tr.classList.add('health-row-selected');
                loadTemplates(r.sender, r.name);
            });
            td.appendChild(b);
            tr.appendChild(td);
            tbody.appendChild(tr);
        });
    }

    // ---- 9) Tabela de templates do sender clicado ----
    let lastTemplates = [];
    async function loadTemplates(sender, name) {
        const label = name ? `${name} (${sender})` : sender;
        $('healthTplCard').hidden = false;
        $('healthTplTitle').textContent = `Templates de ${label}: carregando...`;
        const tbody = $('healthTemplates');
        tbody.replaceChildren();
        try {
            const res = await fetch(`/api/health/templates?sender=${encodeURIComponent(sender)}`, { headers: healthHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : JSON.stringify(data.error || data));
            lastTemplates = data.templates || [];
            const alerts = lastTemplates.filter(isTplAlert).length;
            $('healthTplTitle').textContent = `Templates de ${label}: ${lastTemplates.length}, ${alerts} com alerta`;
            renderTemplates();
            $('healthTplCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (e) {
            $('healthTplTitle').textContent = `Templates de ${label}: erro`;
            emptyRow(tbody, `Erro: ${e.message}`);
        }
    }
    function isTplAlert(t) {
        return TPL_BAD_STATUS.includes(t.status) || t.quality === 'LOW' || t.quality === 'MEDIUM' || t.category === 'MARKETING';
    }
    function renderTemplates() {
        const onlyAlerts = $('healthTplOnlyAlerts').checked;
        const tbody = $('healthTemplates');
        tbody.replaceChildren();
        const list = lastTemplates.filter(t => !onlyAlerts || isTplAlert(t));
        if (!list.length) { emptyRow(tbody, onlyAlerts ? 'Nenhum template com alerta.' : 'Nenhum template.'); return; }
        list.forEach(t => {
            const tr = document.createElement('tr');
            if (isTplAlert(t)) tr.classList.add('health-alert');
            tr.appendChild(cell(t.name));
            tr.appendChild(cell(t.language));
            tr.appendChild(cell(t.category));
            tr.appendChild(cell(t.status));
            tr.appendChild(badge(t.quality));
            tr.appendChild(cell(fmtDate(t.lastUpdatedAt)));
            tbody.appendChild(tr);
        });
    }

    // ---- 10) Eventos ----
    $('btnHealthRefresh').addEventListener('click', loadHealth);
    $('healthSearch').addEventListener('input', renderHealth);
    ['healthFilterQuality', 'healthFilterStatus', 'healthFilterLimit'].forEach(id => $(id).addEventListener('change', renderHealth));
    $('btnHealthClear').addEventListener('click', clearFilters);
    $('healthTplOnlyAlerts').addEventListener('change', renderTemplates);
    // Trocar de conta limpa a tela (os dados eram da outra conta)
    if (typeof accountSelect !== 'undefined') accountSelect.addEventListener('change', () => {
        selectedSender = ''; lastTemplates = []; healthRows = [];
        $('healthTplCard').hidden = true;
        $('healthKpis').replaceChildren();
        $('healthCount').textContent = '';
        $('healthSenders').replaceChildren();
        emptyRow($('healthSenders'), 'Conta trocada. Clique em "Verificar agora".');
        setHealthStatus('');
    });
})();
