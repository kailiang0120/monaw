const LABELS = {
  connected: 'Connected to Monaw',
  connecting: 'Connecting…',
  waiting: 'Waiting for Monaw',
  unpaired: 'Not set up',
};

const reconnectBtn = document.getElementById('reconnect');
let reconnecting = false;

function render(status) {
  const state = status?.state || 'waiting';
  document.getElementById('state').textContent = LABELS[state] || state;
  document.getElementById('detail').textContent = status?.detail || '';
  document.getElementById('dot').className = `dot ${state}`;
  const busy = reconnecting || state === 'connecting';
  reconnectBtn.disabled = busy;
  reconnectBtn.textContent = busy ? 'Connecting…' : 'Reconnect';
}

async function refresh() {
  try {
    const { status } = await chrome.storage.session.get('status');
    render(status);
  } catch (error) {
    render({
      state: 'waiting',
      detail: error instanceof Error ? error.message : 'Unable to read extension status.',
    });
  }
}

document.getElementById('version').textContent = `Version ${chrome.runtime.getManifest().version}`;
reconnectBtn.addEventListener('click', async () => {
  reconnecting = true;
  render({ state: 'connecting' });
  try {
    await chrome.runtime.sendMessage({ type: 'reconnect' });
    reconnecting = false;
    await refresh();
  } catch (error) {
    reconnecting = false;
    render({
      state: 'waiting',
      detail: error instanceof Error ? error.message : 'Reconnect failed. Open Monaw and try again.',
    });
  }
});
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.status) render(changes.status.newValue);
});
refresh();
