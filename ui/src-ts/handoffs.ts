import { createRosterState } from '@colorado-startups/character-kit/app';
import type { UiCharacter } from './types.ts';

export type RosterManager = ReturnType<typeof createRosterState>;

export function createColympusRoster(
  characters: readonly UiCharacter[],
  allUnlocked = true,
): RosterManager {
  return createRosterState(
    characters.map((c) => ({
      slug: c.slug,
      name: c.name,
      role: c.role,
      handoffTargets: [...c.handoffTargets],
    })),
    { allUnlocked, selectedSlug: characters[0]?.slug },
  );
}

export function renderHandoffQueue(
  roster: RosterManager,
  characters: readonly UiCharacter[],
  activeSlug: string,
  onOpenInDesk?: (item: { id: string; from: string; to: string; summary: string }) => void,
): void {
  const select = document.getElementById('handoffTargetSelect') as HTMLSelectElement | null;
  const list = document.getElementById('handoffQueue');
  if (!select || !list) return;

  select.replaceChildren();
  const active = characters.find((c) => c.slug === activeSlug) ?? characters[0];
  const targets = characters.filter((c) => c.slug !== active.slug);
  targets.sort((a, b) => {
    const aPreferred = active.handoffTargets.includes(a.slug) ? 0 : 1;
    const bPreferred = active.handoffTargets.includes(b.slug) ? 0 : 1;
    return aPreferred - bPreferred;
  });

  for (const target of targets) {
    const opt = document.createElement('option');
    opt.value = target.slug;
    opt.textContent = `${target.name} (${target.title})`;
    select.appendChild(opt);
  }

  const snap = roster.snapshot();
  list.replaceChildren();
  if (snap.handoffs.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.textContent = 'No teammate handoffs queued yet.';
    list.appendChild(empty);
    return;
  }

  for (const item of snap.handoffs) {
    const li = document.createElement('li');
    li.className = 'handoff-item';

    const label = document.createElement('span');
    label.textContent = `${item.from} -> ${item.to}: ${item.summary}`;
    li.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'approve-actions';

    if (item.status !== 'completed' && onOpenInDesk) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary';
      openBtn.textContent = 'Open in Desk';
      openBtn.addEventListener('click', () => {
        onOpenInDesk(item);
      });
      actions.appendChild(openBtn);
    }

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'btn btn-ghost';
    doneBtn.textContent = item.status === 'completed' ? 'Done' : 'Complete';
    doneBtn.disabled = item.status === 'completed';
    doneBtn.addEventListener('click', () => {
      roster.completeHandoff(item.id);
      renderHandoffQueue(roster, characters, activeSlug, onOpenInDesk);
    });
    actions.appendChild(doneBtn);

    li.appendChild(actions);
    list.appendChild(li);
  }
}
