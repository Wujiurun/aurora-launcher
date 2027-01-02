import { api, esc, icon, toast, spinner } from '../core.js';

/**
 * 关于页：版本信息 + 开源许可。
 * 许可数据来自构建时生成的 LICENSES/manifest.json，
 * 协议原文放在 LICENSES/<name>@<version>/ 下，可在这里直接看。
 */

const view = {
  licenses: null,
  error: '',
  open: '',
  text: '',
};

const SCOPE_LABEL = {
  runtime: '随包分发',
  build: '构建工具',
  optional: '可选（未随包）',
};

const SCOPE_CLASS = {
  runtime: 'badge-release',
  build: '',
  optional: 'badge-warn',
};

function componentRows(components) {
  if (!components.length) return '';
  return components
    .map((c, i) => {
      const hasText = c.licenseFiles && c.licenseFiles.length;
      const label =
        c.scope === 'optional' && hasText ? '可选（协议随包）' : SCOPE_LABEL[c.scope] || c.scope || '';
      const key = esc(c.name || `i${i}`);
      return `<div class="lic-row">
        <div class="lic-main">
          <strong>${esc(c.name)}</strong>
          ${c.version ? `<span class="hint">${esc(c.version)}</span>` : ''}
          <span class="badge ${SCOPE_CLASS[c.scope] || ''}">${esc(label)}</span>
        </div>
        <div class="lic-side">
          <span class="mono lic-spdx">${esc(c.license || 'UNKNOWN')}</span>
          ${
            hasText
              ? `<button class="btn btn-sm" data-license="${key}">看原文</button>`
              : c.homepage
                ? `<button class="btn btn-sm" data-home="${key}">项目主页</button>`
                : ''
          }
        </div>
      </div>`;
    })
    .join('');
}

export function renderAbout(ctx) {
  const info = ctx.state.info || {};
  const lic = view.licenses;
  const runtime = (lic?.components || []).filter((c) => c.scope === 'runtime');
  const build = (lic?.components || []).filter((c) => c.scope === 'build');
  const optional = (lic?.components || []).filter((c) => c.scope === 'optional');

  return `<div class="page">
    <div class="page-head">
      <div><h1>关于</h1><p>版本信息、开源许可与第三方组件声明</p></div>
      <div class="page-head-actions">
        <button class="btn" data-action="open-licenses">${icon('folder')}打开 LICENSES</button>
      </div>
    </div>

    <div class="about-hero panel">
      <div class="about-mark">${icon('layers')}</div>
      <div class="about-text">
        <h2>Aurostrand <span class="hint">把世界，点亮。</span></h2>
        <div class="about-meta">
          <span class="badge">版本 ${esc(info.version || '1.0.2')}</span>
          <span class="badge">Electron ${esc(String(info.electron || '').split('.')[0] || '-')}</span>
          <span class="badge">Node ${esc(String(info.node || '').split('.')[0] || '-')}</span>
          <span class="badge">Chromium ${esc(String(info.chrome || '').split('.')[0] || '-')}</span>
        </div>
        <p class="hint" style="margin-top:10px">
          本项目自身以 GNU GPL v3（GPL-3.0-only）开源发布，源码：https://github.com/Wujiurun/aurostrand 。
          下面列出随包分发的第三方组件及其协议；协议原文随安装包一起放在 <span class="mono">LICENSES/</span> 目录。
        </p>
        <p class="hint" style="margin-top:6px">
          PCL2 停止更新之后，我们做了一个新的启动器，想把「打开就能玩」这件事接着做下去——它是 PCL2 的精神续作，与 PCL2 原作者没有关系。
        </p>
      </div>
    </div>

    ${
      view.error
        ? `<div class="panel mp-panel" style="margin-top:16px"><div class="hint" style="color:var(--danger)">读取许可清单失败：${esc(
            view.error
          )}</div></div>`
        : !lic
          ? `<div class="panel mp-panel" style="margin-top:16px"><div class="hint">${spinner('读取许可清单…')}</div></div>`
          : `
      <div class="panel mp-panel" style="margin-top:16px">
        <div class="section-head" style="margin-bottom:10px">
          <div class="section-title">${icon('shield')}<h2>随包分发的组件</h2></div>
          <span class="hint">${runtime.length} 个 · 已附协议原文</span>
        </div>
        <div class="lic-list">${componentRows(runtime)}</div>
      </div>

      ${
        optional.length
          ? `<div class="panel mp-panel" style="margin-top:16px">
              <div class="section-head" style="margin-bottom:10px">
                <div class="section-title">${icon('info')}<h2>可选外部程序</h2></div>
                <span class="hint">未随包分发，接入前必须补齐协议</span>
              </div>
              <div class="lic-list">${componentRows(optional)}</div>
            </div>`
          : ''
      }

      <div class="panel mp-panel" style="margin-top:16px">
        <div class="section-head" style="margin-bottom:10px">
          <div class="section-title">${icon('cpu')}<h2>构建工具</h2></div>
          <span class="hint">不随安装包分发，列出便于追溯</span>
        </div>
        <div class="lic-list">${componentRows(build)}</div>
      </div>

      ${
        view.open
          ? `<div class="panel mp-panel" style="margin-top:16px">
              <div class="section-head" style="margin-bottom:8px">
                <div class="section-title">${icon('external')}<h2>${esc(view.open)}</h2></div>
                <button class="icon-btn" data-action="close-license" title="关闭">${icon('close')}</button>
              </div>
              <pre class="license-text" id="license-text">${esc(view.text)}</pre>
            </div>`
          : ''
      }
    `}
  </div>`;
}

export function mountAbout(root, ctx) {
  const requestRender = () => ctx.render();

  root.querySelector('[data-action="open-licenses"]')?.addEventListener('click', async () => {
    try {
      await api.app.openFolder('licenses');
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  root.querySelectorAll('[data-license]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      // 用名字定位：runtime / build / optional 三组是分别渲染的，
      // 用组内下标去查完整清单会串到别的组件上（比如点 Tailscale 打开 adm-zip 的协议）。
      const key = btn.dataset.license;
      const all = view.licenses?.components || [];
      const comp = all.find((c) => c.name === key) || all[Number(key)];
      if (!comp) return;
      const file = (comp.licenseFiles || [])[0];
      if (!file) return;
      try {
        const text = await api.app.licenseText(file);
        view.open = `${comp.name} ${comp.license}`;
        view.text = text;
        requestRender();
      } catch (e) {
        toast(e.message, 'error');
      }
    })
  );

  root.querySelectorAll('[data-home]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const key = btn.dataset.home;
      const all = view.licenses?.components || [];
      const comp = all.find((c) => c.name === key) || all[Number(key)];
      if (comp?.homepage) {
        try {
          await api.app.openExternal(comp.homepage);
        } catch (e) {
          toast(e.message, 'error');
        }
      }
    })
  );

  root.querySelector('[data-action="close-license"]')?.addEventListener('click', () => {
    view.open = '';
    view.text = '';
    requestRender();
  });

  if (!view.licenses && !view.error) {
    api.app
      .licenses()
      .then((data) => {
        view.licenses = data;
        view.error = '';
        requestRender();
      })
      .catch((e) => {
        view.error = e.message;
        requestRender();
      });
  }
}
