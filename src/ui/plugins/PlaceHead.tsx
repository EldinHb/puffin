import type { ReactNode } from 'react';
import type { Place } from '../../protocol/index.ts';
import { engineState, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { placed, placeOf } from '../lib/places.ts';
import { cx } from '../lib/text.ts';
import { openMenu, type MenuItem } from '../shell/state.ts';
import { copiesOf, lookAtCopy, lookAtProject, placeName, whereNow, type Where } from './where.ts';

function chooseProject(anchor: HTMLElement) {
  const { projects, repositories } = engineState();
  const now = whereNow().project?.id;
  openMenu(
    anchor,
    'Project',
    projects.map((project) => ({ text: project.name, sub: placeOf(project, placed(projects, repositories)), checked: project.id === now, run: () => lookAtProject(project.id) })),
  );
}

const copiesIn = (projectId: string | undefined) =>
  [...engineState().chats.values()].filter(({ chat }) => chat.projectId === projectId && copiesOf(chat).length).sort((a, b) => b.chat.updatedAt - a.chat.updatedAt);

function choosePlace(anchor: HTMLElement) {
  const { project, chat: shown } = whereNow();
  const copies = copiesIn(project?.id);
  openMenu(anchor, 'Whose files', [
    { text: 'Your folder', checked: !shown, run: () => lookAtCopy(null) },
    { head: 'Copies in which agents work' },
    ...copies.map(({ chat }): MenuItem => ({ text: chat.title, checked: chat.id === shown?.id, run: () => lookAtCopy(chat.id) })),
  ]);
}

/** The top of a list of a project. */
export function ProjectHead({ title, project, children }: { title: string; project: Where['project']; children?: ReactNode }) {
  return (
    <div className="sidehead">
      <h2>{title}</h2>
      {project && (
        <button type="button" className="text projbtn" aria-haspopup="menu" aria-label={`Project: ${project.name}`} onClick={(event) => chooseProject(event.currentTarget)}>
          <span>{project.name}</span>
          <Icon name="keyboard_arrow_down" />
        </button>
      )}
      {children}
    </div>
  );
}

/** The top of a list of files: which project, and whose files. A copy has its own surface, so that nobody takes it for their folder. */
export function PlaceHead({ title, where: { project, chat }, children }: { title: string; where: Where; children?: ReactNode }) {
  const hasCopies = useEngine(() => copiesIn(project?.id).length > 0);
  const place: Place | null = chat ? { kind: 'copy', chatId: chat.id, repositoryId: '' } : null;
  const name = place ? placeName(place) : 'Your folder';
  const icon = <Icon name={chat ? 'content_copy' : 'folder'} />;
  return (
    <>
      <ProjectHead title={title} project={project}>
        {children}
      </ProjectHead>
      {project &&
        (hasCopies || chat ? (
          <button type="button" className={cx('place', chat && 'copy')} aria-haspopup="menu" aria-label={`Whose files: ${name}`} data-tip={name} data-tip-if-cut onClick={(event) => choosePlace(event.currentTarget)}>
            {icon}
            <span>{name}</span>
            <Icon name="keyboard_arrow_down" />
          </button>
        ) : (
          <p className="place">
            {icon}
            <span>{name}</span>
          </p>
        ))}
    </>
  );
}

/** Says in a tab whose file it is. */
export function PlaceMark({ place }: { place: Place }) {
  const name = useEngine((state) => placeName(place, state));
  return (
    <span className={cx('placemark', place.kind)} data-tip={name} data-tip-if-cut>
      <Icon name={place.kind === 'copy' ? 'content_copy' : 'folder'} />
      <span>{name}</span>
    </span>
  );
}
