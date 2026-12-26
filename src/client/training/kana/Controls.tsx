import { useState, type ReactNode } from "react";
import { PracticeSettings, SettingSwitch, toggleSound, useSoundSettings } from "../../components/PracticeSettings";
import type { Entry, Preferences } from "./progress";
import type { Plan } from "./run";

export type RequestStart = (button: HTMLButtonElement, entry: Entry, plan?: Plan) => void;

export const primary = "btn-keycap max-w-full flex-wrap px-5 py-2.5 text-sm font-bold";

export function StartButton({ entry, start, disabled, children, className = primary, plan }: {
  entry: Entry;
  start: RequestStart;
  children: ReactNode;
  disabled: boolean;
  className?: string;
  plan?: Plan;
}) {
  const { task, from } = entry;
  // A change to a different lesson in another tab need not change this button.
  const request = JSON.stringify([task.id, task.kind === "lesson" && task.revision, from]);
  return <button type="button" data-task={task.id} data-entry={from} data-request={request} className={className}
    disabled={disabled} aria-describedby="kana-storage"
    onClick={e => start(e.currentTarget, entry, plan)}>{children}</button>;
}

export type SaveSettings = (patch: Partial<Preferences>) => void;

export function Settings({ values, locked = false, save, stopped }: {
  values: Preferences;
  locked?: boolean;
  save: SaveSettings;
  stopped: boolean;
}) {
  const { enabled } = useSoundSettings();
  // Keep the board and its accessible text unchanged while the dialog is
  // open. Only preferences the learner actually changed may be written.
  const [draft, setDraft] = useState<Preferences & { initial: Preferences }>();
  const { guide, cheer } = draft ?? values;
  function open(opener: HTMLButtonElement) {
    // WebKit may leave the board focused after a pointer click. Give
    // showModal a definite return target so closing never resumes typing.
    opener.focus({ preventScroll: true });
    const initial = { guide: values.guide, cheer: values.cheer };
    setDraft({ ...initial, initial });
  }
  function dismiss() {
    if (!draft) return;
    const patch: Partial<Preferences> = {};
    if (!locked && guide !== draft.initial.guide) patch.guide = guide;
    if (cheer !== draft.initial.cheer) patch.cheer = cheer;
    if (Object.keys(patch).length) save(patch);
    setDraft(undefined);
  }
  return <PracticeSettings aria-pressed={enabled} onClick={toggleSound} onOpen={open} onDismiss={dismiss} storageError={stopped}>
    <div className="training-settings">
      {locked ? <p className="settings-note">段位の力だめしでは、キーと指のガイドは使えません。</p>
        : <SettingSwitch label="キーと指のガイド" checked={guide} onClick={() => setDraft(d => d && { ...d, guide: !d.guide })} />}
      <SettingSwitch label="応援" description="文字だけで応援します。" checked={cheer}
        onClick={() => setDraft(d => d && { ...d, cheer: !d.cheer })} />
    </div>
  </PracticeSettings>;
}
