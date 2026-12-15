const diamondTreeMetaInput = document.getElementById('diamondTreeDiamondsPerLight');
const diamondTreeMetaStatus = document.getElementById('diamondTreeSettingsStatus');
const diamondTreeLinkStatus = document.getElementById('diamondTreeLinkStatus');
const diamondTreePreviewFrames = [...document.querySelectorAll('.tp-diamond-tree-preview iframe')];

function diamondTreeMetaValue() {
  return Math.max(1, Math.min(1000000, Math.floor(Number(diamondTreeMetaInput?.value) || 500)));
}

function updateDiamondTreePreviewMeta(value = diamondTreeMetaValue()) {
  for (const frame of diamondTreePreviewFrames) {
    frame.contentWindow?.postMessage({ type: 'diamond-tree-settings', diamonds_per_light: value }, location.origin);
  }
}

async function loadDiamondTreeSettings() {
  try {
    const data = await apiFetch('/api/diamond-tree/settings');
    if (!data?.success) throw new Error(data?.error || 'Não foi possível carregar a meta.');
    diamondTreeMetaInput.value = String(data.settings?.diamonds_per_light || 500);
    diamondTreeMetaStatus.textContent = `Meta salva: ${Number(diamondTreeMetaInput.value).toLocaleString('pt-BR')} diamantes por luz.`;
    updateDiamondTreePreviewMeta();
  } catch (error) {
    diamondTreeMetaStatus.textContent = error.message || 'Não foi possível carregar a meta.';
  }
}

async function saveDiamondTreeSettings() {
  const value = diamondTreeMetaValue();
  diamondTreeMetaInput.value = String(value);
  const button = document.getElementById('diamondTreeSaveSettings');
  button.disabled = true;
  diamondTreeMetaStatus.textContent = 'Salvando meta…';
  try {
    const data = await apiFetch('/api/diamond-tree/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diamonds_per_light: value }),
    });
    if (!data?.success) throw new Error(data?.error || 'Não foi possível salvar a meta.');
    diamondTreeMetaInput.value = String(data.settings.diamonds_per_light);
    diamondTreeMetaStatus.textContent = `Meta salva: ${Number(data.settings.diamonds_per_light).toLocaleString('pt-BR')} diamantes por luz.`;
    updateDiamondTreePreviewMeta(data.settings.diamonds_per_light);
  } catch (error) {
    diamondTreeMetaStatus.textContent = error.message || 'Não foi possível salvar a meta.';
  } finally {
    button.disabled = false;
  }
}

async function openDiamondTreeOverlay() {
  const opened = window.open('about:blank', '_blank');
  if (opened) opened.opener = null;
  diamondTreeLinkStatus.textContent = 'Preparando sobreposição…';
  try {
    const url = await stableOverlayUrl('diamond-tree');
    if (!opened) throw new Error('Permita abrir a janela para visualizar a sobreposição.');
    opened.location.href = url;
    diamondTreeLinkStatus.textContent = 'Sobreposição aberta.';
  } catch (error) {
    if (opened) opened.close();
    diamondTreeLinkStatus.textContent = error.message || 'Não foi possível abrir a sobreposição.';
  }
}

async function copyDiamondTreeOverlayLink() {
  diamondTreeLinkStatus.textContent = 'Preparando link permanente…';
  try {
    const url = await stableOverlayUrl('diamond-tree');
    await navigator.clipboard.writeText(url);
    diamondTreeLinkStatus.textContent = 'Link permanente copiado. Cole na fonte de navegador da OBS ou Live Studio.';
  } catch (error) {
    diamondTreeLinkStatus.textContent = error.message || 'Não foi possível copiar o link.';
  }
}

async function openDiamondTreeProgressOverlay() {
  const opened = window.open('about:blank', '_blank');
  if (opened) opened.opener = null;
  diamondTreeProgressLinkStatus.textContent = 'Preparando sobreposição…';
  try {
    const url = await stableOverlayUrl('diamond-tree-progress');
    if (!opened) throw new Error('Permita abrir a janela para visualizar a sobreposição.');
    opened.location.href = url;
    diamondTreeProgressLinkStatus.textContent = 'Sobreposição aberta.';
  } catch (error) {
    if (opened) opened.close();
    diamondTreeProgressLinkStatus.textContent = error.message || 'Não foi possível abrir a sobreposição.';
  }
}

async function copyDiamondTreeProgressOverlayLink() {
  diamondTreeProgressLinkStatus.textContent = 'Preparando link permanente…';
  try {
    const url = await stableOverlayUrl('diamond-tree-progress');
    await navigator.clipboard.writeText(url);
    diamondTreeProgressLinkStatus.textContent = 'Link permanente copiado. Cole na fonte de navegador da OBS ou Live Studio.';
  } catch (error) {
    diamondTreeProgressLinkStatus.textContent = error.message || 'Não foi possível copiar o link.';
  }
}

document.getElementById('diamondTreeSaveSettings')?.addEventListener('click', saveDiamondTreeSettings);
document.getElementById('diamondTreeOpen')?.addEventListener('click', openDiamondTreeOverlay);
document.getElementById('diamondTreeCopy')?.addEventListener('click', copyDiamondTreeOverlayLink);
const diamondTreeProgressLinkStatus = document.getElementById('diamondTreeProgressLinkStatus');
document.getElementById('diamondTreeProgressOpen')?.addEventListener('click', openDiamondTreeProgressOverlay);
document.getElementById('diamondTreeProgressCopy')?.addEventListener('click', copyDiamondTreeProgressOverlayLink);
diamondTreeMetaInput?.addEventListener('input', () => updateDiamondTreePreviewMeta());
diamondTreePreviewFrames.forEach(frame => frame.addEventListener('load', () => updateDiamondTreePreviewMeta()));
void loadDiamondTreeSettings();
