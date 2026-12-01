/**
 * Edit and delete controls for a note row.
 *
 * Shared by the round page and the account page, which lay a note out
 * differently but correct it the same way. Built in script, so its rules live
 * in global.css.
 */
import { updateNote, deleteNote } from './api';

interface Note {
  id: string;
  body: string;
}

/**
 * Appends Edit and Delete to `li`. Editing swaps `body` for a textarea in
 * place; `onChanged` runs once a change has been saved so the caller can
 * redraw from the server.
 */
export function makeNoteEditable(li: HTMLElement, body: HTMLElement, note: Note, onChanged: () => void) {
  const tools = document.createElement('span');
  tools.className = 'note-tools';

  const edit = tool('Edit');
  const del = tool('Delete');
  tools.append(edit, del);
  li.append(tools);

  edit.addEventListener('click', () => openEditor());

  // Two presses rather than a browser dialog: a note is small enough that the
  // confirmation can sit where the button was.
  let armed: ReturnType<typeof setTimeout> | undefined;
  del.addEventListener('click', async () => {
    if (!armed) {
      del.textContent = 'Delete for good';
      del.dataset.armed = 'true';
      armed = setTimeout(() => {
        armed = undefined;
        del.textContent = 'Delete';
        delete del.dataset.armed;
      }, 4000);
      return;
    }
    clearTimeout(armed);
    del.disabled = true;
    try {
      await deleteNote(note.id);
      onChanged();
    } catch (err) {
      del.disabled = false;
      del.textContent = (err as Error).message;
    }
  });

  function openEditor() {
    const form = document.createElement('form');
    form.className = 'note-edit';

    const area = document.createElement('textarea');
    area.className = 'field note-edit-area';
    area.rows = Math.min(8, Math.max(2, note.body.split('\n').length + 1));
    area.maxLength = 4000;
    area.value = note.body;
    area.setAttribute('aria-label', 'Edit note');

    const actions = document.createElement('div');
    actions.className = 'queue-actions';
    const save = document.createElement('button');
    save.className = 'chip';
    save.type = 'submit';
    save.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.className = 'chip';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const status = document.createElement('span');
    status.className = 'label label-muted sub-edit-status';
    actions.append(save, cancel, status);
    form.append(area, actions);

    const close = () => {
      form.remove();
      body.hidden = false;
      tools.hidden = false;
    };

    cancel.addEventListener('click', close);
    area.addEventListener('keydown', e => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) form.requestSubmit();
    });

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const text = area.value.trim();
      if (!text) { status.textContent = 'A note needs some text. Delete it instead.'; return; }
      if (text === note.body) { close(); return; }
      save.disabled = true;
      try {
        await updateNote(note.id, text);
        onChanged();
      } catch (err) {
        save.disabled = false;
        status.textContent = (err as Error).message;
      }
    });

    body.hidden = true;
    tools.hidden = true;
    body.after(form);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }
}

function tool(label: string) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'note-tool';
  b.textContent = label;
  return b;
}
