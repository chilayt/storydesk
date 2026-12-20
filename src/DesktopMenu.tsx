import { useEffect, useRef, useState } from 'react';
import { Icon } from './components';

type Command = { label: string; icon: string; run: () => void; disabled?: boolean; shortcut?: string };
export function DesktopMenu({ groups, placement = 'below' }: {
  groups: { label: string; icon?: string; commands: Command[] }[];
  placement?: 'above' | 'below';
}) {
  const [open, setOpen] = useState<string>();
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setOpen(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(undefined);
      menuRef.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div className={`desktop-menu desktop-menu-${placement}`} ref={menuRef}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(undefined); }}>
    {groups.map(group => <div className="desktop-menu-group" key={group.label}>
      <button type="button" className="desktop-menu-trigger" aria-expanded={open === group.label}
        title={group.label} aria-label={group.label} onClick={() => setOpen(open === group.label ? undefined : group.label)}>
        {group.icon ? <Icon name={group.icon} size={17}/> : group.label}
      </button>
      {open === group.label && <div className="desktop-menu-items" role="group" aria-label={group.label}>
        {group.commands.map(command => <button type="button" key={command.label} disabled={command.disabled} onClick={() => {
          setOpen(undefined);
          command.run();
        }}><Icon name={command.icon} size={16}/><span>{command.label}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}</button>)}
      </div>}
    </div>)}
  </div>;
}
