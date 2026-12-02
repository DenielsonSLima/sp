let titleSequence = 0;

export function createAdjustmentDialog(host, { title, content, onClose, canClose = () => true }) {
  const document = host.ownerDocument;
  const dialog = document.createElement('dialog');
  dialog.className = 'schedule-dialog schedule-adjustment';
  const titleId = `schedule-adjustment-title-${++titleSequence}`;
  const trigger = document.activeElement;
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `<header class="adjustment-header"><h2 id="${titleId}">${title}</h2>
    <button class="form-dialog-close" type="button" data-close-adjustment aria-label="Fechar">×</button></header>${content}`;
  const closeButton = dialog.querySelector('[data-close-adjustment]');
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  function close() {
    if (disposed || !canClose()) return;
    dispose();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    onClose?.();
  }
  closeButton.onclick = close;
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  host.append(dialog);
  dialog.showModal();
  return { dialog, closeButton, close, dispose };
}
