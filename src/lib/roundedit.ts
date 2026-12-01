/**
 * Corrects what a submitted round says.
 *
 * Submitters describe a round in their own words, and a title with a typo in
 * it is a round nobody searching finds. The fields come from the record itself
 * rather than the submissions table, because the table only keeps the handful
 * of columns the admin queue shows.
 *
 * What cannot be edited here: the slug, which is the round's address and the
 * name its audio is filed under, and the link, because a different link is a
 * different recording and has to be probed and ingested rather than typed over.
 *
 * Used by the admin queue, the account page and the round page, so the rules
 * for it live in global.css: the form is built in script and scoped styles
 * never reach it.
 */
import { getRoundRecord, editRecording, FieldErrors } from './api';

const EDIT_FIELDS: Array<{ name: string; label: string; kind?: 'select'; options?: Array<[string, string]> }> = [
  { name: 'title', label: 'Round title' },
  { name: 'resolution', label: 'Resolution' },
  { name: 'aff', label: 'Aff' },
  { name: 'neg', label: 'Neg' },
  { name: 'tags', label: 'Tags' },
  { name: 'decision', label: 'Decision' },
  { name: 'year', label: 'Year' },
  { name: 'tournament', label: 'Tournament' },
  { name: 'format', label: 'Format', kind: 'select', options: [['parli', 'parli'], ['policy', 'policy']] },
  { name: 'level', label: 'Level', kind: 'select', options: [['college', 'college'], ['hs', 'high school']] },
];

// The ones that hold a sentence get the whole row; a resolution or a neg in a
// fifth of the width is a field you have to scroll to read.
const WIDE = ['title', 'resolution', 'aff', 'neg', 'tags'];

export interface EditorOptions {
  /** Cancelled, or saved and shown its confirmation. The form is already gone. */
  onClose: () => void;
  /** Saved. Runs after the confirmation has been read, just before onClose. */
  onSaved?: (fields: Record<string, string>) => void;
}

export async function openRoundEditor(host: HTMLElement, objectID: string, opts: EditorOptions) {
  const form = document.createElement('form');
  form.className = 'sub-edit';
  form.innerHTML = '<p class="queue-note">Reading the round.</p>';
  host.append(form);

  const close = () => { form.remove(); opts.onClose(); };

  let record: any;
  try {
    ({ record } = await getRoundRecord(objectID));
  } catch (err) {
    form.innerHTML = '';
    const failed = document.createElement('p');
    failed.className = 'queue-note';
    failed.textContent = `Could not read the round: ${(err as Error).message}`;
    form.append(failed);
    return form;
  }

  form.innerHTML = '';
  const grid = document.createElement('div');
  grid.className = 'sub-edit-grid';

  for (const f of EDIT_FIELDS) {
    const wrap = document.createElement('label');
    wrap.className = 'sub-edit-field';
    const name = document.createElement('span');
    name.className = 'label label-muted';
    name.textContent = f.label;

    let input: HTMLInputElement | HTMLSelectElement;
    if (f.kind === 'select') {
      input = document.createElement('select');
      input.className = 'field';
      for (const [value, text] of f.options!) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = text;
        input.append(opt);
      }
      input.value = record[f.name] ?? '';
    } else {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'field';
      input.value = f.name === 'tags'
        ? (record._tags ?? []).join(', ')
        : (record[f.name] ?? '');
    }
    input.name = f.name;
    if (WIDE.includes(f.name)) wrap.classList.add('sub-edit-wide');
    // The two descriptions are filed in lower case, so the field shows what
    // will be filed rather than leaving the server to correct it quietly.
    if (f.name === 'aff' || f.name === 'neg') {
      input.addEventListener('blur', () => { input.value = input.value.trim().toLowerCase(); });
    }

    const hint = document.createElement('span');
    hint.className = 'sub-edit-hint';
    wrap.append(name, input, hint);
    grid.append(wrap);
  }

  const fixed = document.createElement('p');
  fixed.className = 'queue-note sub-edit-fixed';
  fixed.textContent = `The link stays ${record.link ?? 'as submitted'}. A different recording is a new submission.`;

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
  cancel.addEventListener('click', close);
  const status = document.createElement('span');
  status.className = 'label label-muted sub-edit-status';
  actions.append(save, cancel, status);

  form.append(grid, fixed, actions);
  (form.querySelector('[name="title"]') as HTMLInputElement | null)?.focus();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    form.querySelectorAll<HTMLElement>('.sub-edit-hint').forEach(h => { h.textContent = ''; });
    status.textContent = '';

    const value = (name: string) =>
      (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value.trim();
    const fields: Record<string, string> = {};
    for (const f of EDIT_FIELDS) fields[f.name] = value(f.name);
    const tags = fields.tags.split(',').map(t => t.trim()).filter(Boolean);

    save.disabled = true;
    try {
      const saved = await editRecording(objectID, {
        title: fields.title,
        resolution: fields.resolution,
        aff: fields.aff,
        neg: fields.neg,
        decision: fields.decision,
        year: fields.year,
        tournament: fields.tournament,
        format: fields.format,
        level: fields.level,
        tags,
      });
      // Search has it already. Whether the round's own page has it depends on
      // a rebuild, so say which of the two happened rather than leaving the
      // reader to wonder why the page still reads the old way.
      status.textContent = saved.rebuilding
        ? 'Saved. The round page is rebuilding and catches up in a few minutes.'
        : 'Saved. The round page catches up on the next deploy.';
      setTimeout(() => {
        opts.onSaved?.(fields);
        close();
      }, 2200);
    } catch (err) {
      save.disabled = false;
      if (err instanceof FieldErrors) {
        for (const [name, message] of Object.entries(err.fields)) {
          const field = form.querySelector(`[name="${name}"]`);
          const hint = field?.parentElement?.querySelector('.sub-edit-hint');
          if (hint) hint.textContent = message;
        }
        status.textContent = 'Not saved';
      } else {
        status.textContent = (err as Error).message;
      }
    }
  });

  return form;
}
