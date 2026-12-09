'use client';

import { useId, useState } from 'react';

import { ActionDialog } from '@/components/ActionDialog';
import { useAction } from '@/util/forms/useAction';
import { EmailRetryAdvice } from '../presentation';
import {
	adjustPartnerQuota,
	createPartner,
	resendWelcome,
	rotatePartnerLink,
	setPartnerDisabled,
} from './actions';

/** The same cap as `reasonSchema` in `actions.ts`. */
const MAX_REASON_LENGTH = 500;

/** Copies the Partner Link; `revealable` adds a toggle that shows the URL. */
export function CopyLink({
	url,
	revealable = false,
}: {
	url: string;
	revealable?: boolean;
}) {
	const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
	const [revealed, setRevealed] = useState(false);

	return (
		<span className="d-inline-flex flex-wrap align-items-center gap-2">
			{revealable && (
				<button
					type="button"
					className="btn btn-sm btn-link"
					aria-expanded={revealed}
					onClick={() => setRevealed((shown) => !shown)}
				>
					{revealed ? 'Hide Partner Link URL' : 'Reveal Partner Link URL'}
				</button>
			)}
			<button
				type="button"
				className="btn btn-sm btn-outline-secondary"
				onClick={async () => {
					try {
						await navigator.clipboard.writeText(url);
						setState('copied');
					} catch {
						// Insecure context or a denied permission: show the URL to copy by hand.
						setState('failed');
						setRevealed(true);
					}
					setTimeout(() => setState('idle'), 2000);
				}}
			>
				{state === 'copied'
					? 'Copied'
					: state === 'failed'
						? 'Copy failed'
						: 'Copy Link'}
			</button>
			{revealed && <code className="small text-break">{url}</code>}
		</span>
	);
}

export function CreatePartnerForm() {
	const { run, pending, feedback } = useAction();
	const [name, setName] = useState('');
	const [grant, setGrant] = useState('10');
	const parsedGrant = Number(grant.trim());
	const validGrant =
		grant.trim() !== '' && Number.isInteger(parsedGrant) && parsedGrant >= 1;

	return (
		<div className="card">
			<div className="card-body">
				<h2 className="h6 text-body-secondary">Create partner</h2>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						run(() => createPartner(name, parsedGrant), {
							onSuccess: () => {
								setName('');
							},
						});
					}}
				>
					<div className="mb-3">
						<label className="form-label" htmlFor="partner-name">
							Partner Name
						</label>
						<input
							id="partner-name"
							className="form-control"
							aria-describedby="partner-name-hint"
							value={name}
							disabled={pending}
							onChange={(event) => setName(event.target.value)}
						/>
						<div id="partner-name-hint" className="form-text">
							Shown to applicants on the join page.
						</div>
					</div>
					<div className="mb-3">
						<label className="form-label" htmlFor="partner-grant">
							Initial grant
						</label>
						<input
							id="partner-grant"
							type="number"
							min={1}
							step={1}
							className="form-control"
							value={grant}
							disabled={pending}
							onChange={(event) => setGrant(event.target.value)}
						/>
						<div className="form-text">
							How many people can join through the link.
						</div>
					</div>
					<button
						type="submit"
						className="btn btn-primary"
						disabled={pending || !name.trim() || !validGrant}
					>
						{pending ? 'Creating…' : 'Create partner'}
					</button>
					{feedback}
				</form>
			</div>
		</div>
	);
}

/** Shown in the Partner's History under the line it explains. */
function ReasonField({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) {
	const id = useId();

	return (
		<div className="mt-3">
			<label className="form-label small" htmlFor={id}>
				Why? <span className="text-body-secondary">(optional)</span>
			</label>
			<textarea
				id={id}
				className="form-control form-control-sm"
				rows={3}
				maxLength={MAX_REASON_LENGTH}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				placeholder="Recorded in the Partner’s history"
			/>
		</div>
	);
}

export function RotateLinkButton({
	partnerId,
	name,
}: {
	partnerId: string;
	name: string;
}) {
	const [reason, setReason] = useState('');

	return (
		<ActionDialog
			className="btn btn-sm btn-outline-secondary"
			label="Rotate link"
			title={`Rotate ${name}’s link?`}
			confirmLabel="Rotate"
			pendingLabel="Rotating…"
			danger
			action={() => rotatePartnerLink(partnerId, reason)}
			onClose={() => setReason('')}
		>
			<p className="mb-0">
				This makes a new link and stops the current one working at once. Anyone
				holding the old link will see it as no longer active.
			</p>
			<ReasonField value={reason} onChange={setReason} />
		</ActionDialog>
	);
}

export function DisabledToggle({
	partnerId,
	name,
	disabled,
}: {
	partnerId: string;
	name: string;
	disabled: boolean;
}) {
	const [reason, setReason] = useState('');

	return (
		<ActionDialog
			className={`btn btn-sm ${
				disabled ? 'btn-outline-primary' : 'btn-outline-secondary'
			}`}
			label={disabled ? 'Enable' : 'Disable'}
			title={disabled ? `Enable ${name}’s link?` : `Disable ${name}’s link?`}
			action={() =>
				setPartnerDisabled(partnerId, !disabled, disabled ? undefined : reason)
			}
			onClose={() => setReason('')}
		>
			<p className="mb-0">
				{disabled
					? 'The link takes applications again, up to the quota left.'
					: 'The link stops taking applications. The code and the quota are kept.'}
			</p>
			{!disabled && <ReasonField value={reason} onChange={setReason} />}
		</ActionDialog>
	);
}

export function AdjustQuotaForm({ partnerId }: { partnerId: string }) {
	const { run, pending, feedback } = useAction();
	const [delta, setDelta] = useState('1');
	const parsedDelta = Number(delta.trim());
	const validDelta =
		delta.trim() !== '' && Number.isInteger(parsedDelta) && parsedDelta !== 0;
	const [reason, setReason] = useState('');

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				run(() => adjustPartnerQuota(partnerId, parsedDelta, reason), {
					onSuccess: () => setReason(''),
				});
			}}
		>
			<div className="row g-2 align-items-end">
				<div className="col-4">
					<label className="form-label small" htmlFor="quota-delta">
						Members
					</label>
					<input
						id="quota-delta"
						type="number"
						step={1}
						className="form-control form-control-sm"
						value={delta}
						onChange={(event) => setDelta(event.target.value)}
					/>
				</div>
				<div className="col-8">
					<label className="form-label small" htmlFor="quota-reason">
						Why
					</label>
					<input
						id="quota-reason"
						className="form-control form-control-sm"
						value={reason}
						onChange={(event) => setReason(event.target.value)}
						placeholder="Second cohort"
					/>
				</div>
			</div>
			<button
				type="submit"
				className="btn btn-sm btn-outline-primary mt-2"
				disabled={pending || !reason.trim() || !validDelta}
			>
				{pending ? 'Saving…' : 'Adjust quota'}
			</button>
			<div className="form-text">
				A negative number takes quota away. This is recorded in the ledger.
			</div>
			{feedback}
		</form>
	);
}

export function ResendWelcomeButton({
	partnerId,
	applicationId,
	email,
}: {
	partnerId: string;
	applicationId: string;
	email: string;
}) {
	return (
		<ActionDialog
			className="btn btn-sm btn-outline-secondary"
			label="Resend welcome"
			title={`Resend the welcome to ${email}?`}
			confirmLabel="Resend"
			pendingLabel="Sending…"
			refresh="always"
			action={() => resendWelcome(partnerId, applicationId)}
			errorDetail={(result) => (
				<EmailRetryAdvice
					result={result}
					email={email}
					notSent="Nothing was emailed."
				/>
			)}
		>
			<p className="mb-0">
				This sends a new Slack invite and stops the previous link working.
			</p>
		</ActionDialog>
	);
}
