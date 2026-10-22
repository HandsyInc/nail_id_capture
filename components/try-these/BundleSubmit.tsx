'use client';

import { useState } from 'react';

/**
 * Submit button for the consolidated Try These form, with a photo-payload
 * guard.
 *
 * A three-shape bundle can carry up to thirty photo inputs in one multipart
 * POST, and a server action on Vercel rejects request bodies over 4.5 MB.
 * Without this check, an artist who attached a handful of full-size phone
 * photos would fill in the whole form, press Submit, and lose everything to
 * an opaque 413.
 *
 * Failing here — before submit, naming the total and what to do — is the
 * difference between a two-second fix and a lost session. The threshold is
 * set below the hard limit to leave room for the text fields.
 */

const MAX_PHOTO_BYTES = 3.5 * 1024 * 1024;

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BundleSubmit({ formId }: { formId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleClick(e: React.MouseEvent<HTMLButtonElement>) {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;

    const inputs = Array.from(
      form.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    );

    let total = 0;
    let count = 0;
    for (const input of inputs) {
      for (const file of Array.from(input.files ?? [])) {
        total += file.size;
        count++;
      }
    }

    if (total > MAX_PHOTO_BYTES) {
      e.preventDefault();
      setError(
        `Your ${count} photo${count === 1 ? '' : 's'} total ${formatMb(total)}, which is too large to send in one go (limit ${formatMb(MAX_PHOTO_BYTES)}). ` +
          'Please remove a few photos and submit again — your written answers are all still here.',
      );
      return;
    }

    setError(null);
    setSubmitting(true);
  }

  return (
    <>
      {error && (
        <p
          role="alert"
          style={{
            marginTop: '1rem',
            padding: '0.75rem 1rem',
            border: '1px solid #f87171',
            borderRadius: 8,
            color: '#fca5a5',
            fontSize: '0.9rem',
          }}
        >
          {error}
        </p>
      )}

      <button
        type="submit"
        form={formId}
        onClick={handleClick}
        disabled={submitting}
        style={{
          marginTop: '1.5rem',
          width: '100%',
          padding: '0.9rem',
          background: '#111827',
          color: 'white',
          border: 'none',
          borderRadius: 8,
          fontWeight: 600,
          fontSize: '1rem',
          opacity: submitting ? 0.6 : 1,
        }}
      >
        {submitting ? 'Sending…' : 'Submit all feedback'}
      </button>
    </>
  );
}
