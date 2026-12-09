'use client';

import { useEffect, useRef } from 'react';

import { INTERACTION_FIELD } from './spamGuardFieldNames';

/**
 * Hidden field carrying `keys,pointers,pastes`: trusted keydown, pointerdown on
 * a form control, and paste events the form saw. Keyless `input` and untrusted
 * events are ignored because a script's `fill()` or `dispatchEvent` produces
 * exactly those. Quarantine evidence only: `suspectSpam` reads it,
 * docs/adr/0017.
 */
export function InteractionEvidence() {
	const field = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const input = field.current;
		const form = input?.form;
		if (!input || !form) return;

		const counts = { keys: 0, pointers: 0, pastes: 0 };
		const count = (key: keyof typeof counts) => (event: Event) => {
			if (!event.isTrusted) return;
			if (
				key === 'pointers' &&
				!(event.target as Element).closest('input, textarea, select, label')
			)
				return;
			counts[key]++;
			input.value = `${counts.keys},${counts.pointers},${counts.pastes}`;
		};

		const listeners = [
			['keydown', count('keys')],
			['pointerdown', count('pointers')],
			['paste', count('pastes')],
		] as const;
		for (const [type, listener] of listeners)
			form.addEventListener(type, listener);
		return () => {
			for (const [type, listener] of listeners)
				form.removeEventListener(type, listener);
		};
	}, []);

	return (
		<input ref={field} type="hidden" name={INTERACTION_FIELD} defaultValue="" />
	);
}
