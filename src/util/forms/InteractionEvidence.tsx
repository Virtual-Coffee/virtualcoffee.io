'use client';

import { useEffect, useRef } from 'react';

import { INTERACTION_FIELD } from './spamGuardFieldNames';

/**
 * Hidden field carrying `keys,pointers,pastes,inputs`: how many keydown,
 * pointerdown, paste and keyless input events (autofill, dictation) the form
 * saw. A bot that sets values from script produces none. Quarantine evidence
 * only: `suspectSpam` reads it, docs/adr/0017.
 */
export function InteractionEvidence() {
	const field = useRef<HTMLInputElement>(null);

	useEffect(() => {
		const input = field.current;
		const form = input?.form;
		if (!input || !form) return;

		const counts = { keys: 0, pointers: 0, pastes: 0, inputs: 0 };
		let typing = false;
		const write = () => {
			input.value = `${counts.keys},${counts.pointers},${counts.pastes},${counts.inputs}`;
		};

		const onKeydown = () => {
			counts.keys++;
			typing = true;
			write();
		};
		const onPointerdown = () => {
			counts.pointers++;
			write();
		};
		const onPaste = () => {
			counts.pastes++;
			write();
		};
		const onInput = () => {
			if (typing) typing = false;
			else counts.inputs++;
			write();
		};

		form.addEventListener('keydown', onKeydown);
		form.addEventListener('pointerdown', onPointerdown);
		form.addEventListener('paste', onPaste);
		form.addEventListener('input', onInput);
		return () => {
			form.removeEventListener('keydown', onKeydown);
			form.removeEventListener('pointerdown', onPointerdown);
			form.removeEventListener('paste', onPaste);
			form.removeEventListener('input', onInput);
		};
	}, []);

	return (
		<input ref={field} type="hidden" name={INTERACTION_FIELD} defaultValue="" />
	);
}
