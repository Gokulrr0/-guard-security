import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { Badge, IconButton } from './components';
import type { SelectOption } from './utils';
import { cx, isDomain, isSnowflake, normalizeDomain } from './utils';

export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  stacked = false,
  className,
}: {
  label: string;
  description?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  stacked?: boolean;
  className?: string;
}) {
  return (
    <div className={cx('setting-row', stacked && 'setting-row--stacked', className)}>
      <div className="setting-row__info">
        <label className="setting-row__label" htmlFor={htmlFor}>{label}</label>
        {description && <p className="setting-row__description">{description}</p>}
      </div>
      <div className="setting-row__control">{children}</div>
    </div>
  );
}

export function SwitchField({
  label,
  description,
  checked,
  onChange,
  disabled = false,
  danger = false,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <SettingRow label={label} description={description}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className={cx('switch', checked && 'switch--on', danger && checked && 'switch--danger')}
        onClick={() => onChange(!checked)}
      >
        <span className="switch__thumb" />
      </button>
    </SettingRow>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  hint,
  unit,
  onChange,
  onError,
  errorKey,
  disabled = false,
  integer = true,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  hint?: ReactNode;
  unit?: string;
  onChange: (value: number) => void;
  onError: (key: string, message: string | null) => void;
  errorKey: string;
  disabled?: boolean;
  integer?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText((current) => {
      const parsed = Number(current);
      const inRange = Number.isFinite(parsed) && parsed >= min && parsed <= max && (integer ? Number.isInteger(parsed) : true);
      if (current.trim() && inRange && parsed === value) return current;
      return String(value);
    });
  }, [value, min, max, integer]);

  const update = (raw: string) => {
    setText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      onError(errorKey, 'Enter a value.');
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) {
      onError(errorKey, integer ? 'Must be a whole number.' : 'Enter a valid number.');
      return;
    }
    if (parsed < min || parsed > max) {
      onError(errorKey, `Must be between ${min} and ${max}.`);
      return;
    }
    onError(errorKey, null);
    if (parsed !== value) onChange(parsed);
  };

  const numeric = Number(text);
  const invalid =
    text.trim() === '' ||
    !Number.isFinite(numeric) ||
    (integer && !Number.isInteger(numeric)) ||
    numeric < min ||
    numeric > max;

  return (
    <div className={cx('number-field', invalid && 'field--invalid')}>
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="input-wrap">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          className="input input--number"
          min={min}
          max={max}
          step={integer ? 1 : 'any'}
          value={text}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(e) => update(e.target.value)}
        />
        {unit && <span className="input-wrap__unit">{unit}</span>}
      </div>
      <p className="field-hint">{hint ?? `Range: ${min}–${max}`}</p>
    </div>
  );
}

export function SelectField({
  label,
  value,
  options,
  onChange,
  hint,
  placeholder = 'Not configured',
  disabled = false,
}: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  hint?: ReactNode;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="select-field">
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="select-wrap">
        <select id={id} className="input input--select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">{placeholder}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}{option.subtitle ? ` (${option.subtitle})` : ''}
            </option>
          ))}
        </select>
      </div>
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

export function ChoiceField({
  label,
  value,
  options,
  onChange,
  hint,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string; description?: string }>;
  onChange: (value: string) => void;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="choice-field">
      <label className="field-label" htmlFor={id}>{label}</label>
      <select
        id={id}
        className="input input--select"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      {(hint || options.find((o) => o.value === value)?.description) && (
        <p className="field-hint">{hint ?? options.find((o) => o.value === value)?.description}</p>
      )}
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  maxLength,
  id: providedId,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: ReactNode;
  maxLength?: number;
  id?: string;
  autoFocus?: boolean;
}) {
  const generated = useId();
  const id = providedId ?? generated;
  return (
    <div className="text-field">
      <label className="field-label" htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        className="input"
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

export function ChipsEditor({
  label,
  values,
  onChange,
  placeholder = 'Add an entry and press Enter',
  hint,
  normalize = (v) => v.trim(),
  validate,
  suggestions,
  suggestionLabel = 'Add from server',
  max = 200,
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  hint?: ReactNode;
  normalize?: (value: string) => string;
  validate?: (value: string) => string | null;
  suggestions?: SelectOption[];
  suggestionLabel?: string;
  max?: number;
}) {
  const id = useId();
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState('');

  const add = (raw: string) => {
    const cleaned = normalize(raw);
    if (!cleaned) return;
    const validationError = validate?.(cleaned) ?? null;
    if (validationError) {
      setError(validationError);
      return;
    }
    if (values.includes(cleaned)) {
      setInput('');
      setError(null);
      return;
    }
    if (values.length >= max) {
      setError(`Maximum of ${max} entries.`);
      return;
    }
    onChange([...values, cleaned]);
    setInput('');
    setError(null);
  };

  const remove = (value: string) => {
    onChange(values.filter((item) => item !== value));
    setError(null);
  };

  return (
    <div className="chips-editor">
      <label className="field-label" htmlFor={id}>{label}</label>
      <div className="chips-editor__box">
        {values.length > 0 ? (
          <div className="chips-editor__list">
            {values.map((value) => (
              <span className="chip" key={value}>
                <span className="chip__text">{value}</span>
                <button type="button" className="chip__remove" aria-label={`Remove ${value}`} onClick={() => remove(value)}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <span className="chips-editor__empty">No entries yet</span>
        )}
        <div className="chips-editor__input-row">
          <input
            id={id}
            type="text"
            className="chips-editor__input"
            value={input}
            placeholder={placeholder}
            aria-invalid={Boolean(error)}
            onChange={(e) => {
              setInput(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                add(input.split(',')[0] ?? '');
              } else if (e.key === 'Backspace' && !input && values.length) {
                remove(values[values.length - 1]);
              }
            }}
          />
          {input.trim() && (
            <IconButton label={`Add ${input.trim()}`} onClick={() => add(input)}>
              <Plus size={15} />
            </IconButton>
          )}
        </div>
        {suggestions && suggestions.length > 0 && (
          <div className="chips-editor__suggest">
            <select
              aria-label={suggestionLabel}
              className="input input--select input--compact"
              value={suggestion}
              onChange={(e) => {
                const value = e.target.value;
                setSuggestion('');
                if (value) add(value);
              }}
            >
              <option value="">{suggestionLabel}…</option>
              {suggestions
                .filter((option) => !values.includes(option.value))
                .map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}{option.subtitle ? ` (${option.subtitle})` : ''}
                  </option>
                ))}
            </select>
          </div>
        )}
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

export function SnowflakeChips({
  label,
  values,
  onChange,
  hint,
  placeholder = 'Paste Discord ID and press Enter',
  suggestions,
  suggestionLabel,
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  hint?: ReactNode;
  placeholder?: string;
  suggestions?: SelectOption[];
  suggestionLabel?: string;
}) {
  return (
    <ChipsEditor
      label={label}
      values={values}
      onChange={onChange}
      placeholder={placeholder}
      hint={hint}
      normalize={(v) => v.trim().replace(/^<@!?|>$/g, '')}
      validate={(v) => (isSnowflake(v) ? null : 'Must be a 17–20 digit Discord ID.')}
      suggestions={suggestions}
      suggestionLabel={suggestionLabel}
    />
  );
}

export function DomainChips({
  label,
  values,
  onChange,
  hint,
  placeholder = 'example.com',
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  hint?: ReactNode;
  placeholder?: string;
}) {
  return (
    <ChipsEditor
      label={label}
      values={values}
      onChange={onChange}
      placeholder={placeholder}
      hint={hint}
      normalize={normalizeDomain}
      validate={(v) => (isDomain(v) ? null : 'Enter a valid domain like example.com.')}
    />
  );
}

export function WordChips({
  label,
  values,
  onChange,
  hint,
  placeholder = 'Add a word or phrase',
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  hint?: ReactNode;
  placeholder?: string;
}) {
  return (
    <ChipsEditor
      label={label}
      values={values}
      onChange={onChange}
      placeholder={placeholder}
      hint={hint}
      normalize={(v) => v.trim()}
      validate={(v) => {
        if (v.length < 1 || v.length > 100) return 'Each entry must be 1–100 characters.';
        return null;
      }}
    />
  );
}

export function Callout({
  tone = 'info',
  title,
  children,
  icon,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  title?: string;
  children: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className={cx('callout', `callout--${tone}`)}>
      <span className="callout__icon" aria-hidden="true">{icon}</span>
      <div className="callout__body">
        {title && <strong>{title}</strong>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function FieldGroup({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="field-group">
      <div className="field-group__header">
        <h3>{title}</h3>
        {description && <p>{description}</p>}
      </div>
      <div className="field-group__body">{children}</div>
    </div>
  );
}

export function CountBadge({ count }: { count: number }) {
  return <Badge tone={count > 0 ? 'teal' : 'neutral'}>{count}</Badge>;
}
