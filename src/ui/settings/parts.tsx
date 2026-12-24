/** Pieces that Settings and the first run share. */
import type { ReactNode } from 'react';
import { SectionHead, type IconName } from '../parts';

export function Section({ title, icon, about, children }: { title: string; icon: IconName; about?: string; children: ReactNode }) {
  return (
    <section className="sheet" data-kind={icon} aria-label={title}>
      <SectionHead title={title} icon={icon} />
      {about && <p className="settings-desc">{about}</p>}
      {children}
    </section>
  );
}

export function Row({ label, help, children }: { label: string; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-label">{label}</div>
        {help && <div className="setting-help">{help}</div>}
      </div>
      <div className="setting-actions">{children}</div>
    </div>
  );
}

export function Choices<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly (readonly [T, string, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="choice-list">
      <legend className="sr-only">{label}</legend>
      {choices.map(([key, title, about]) => (
        // The words are inside, one level deeper than the rule looks.
        // eslint-disable-next-line jsx-a11y/label-has-associated-control
        <label key={key} className={key === value ? 'choice-item is-selected' : 'choice-item'}>
          <input type="radio" className="choice-radio" name={label} checked={key === value} onChange={() => onChange(key)} />
          <span>
            <span className="choice-title">{title}</span>
            <span className="choice-desc">{about}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
