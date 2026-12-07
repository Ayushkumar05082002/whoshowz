/**
 * hq sign-in: email → 6-digit code → authenticator app (set one up the first time, then a code
 * from it every time). Every hq route needs that second step (aal2).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { EMAIL_RE, OTP_RE } from '@shared/rules.ts';
import froggy from '../../../assets/img/froggy/froggy-480.webp';
import type { AuthState, TotpEnrolment } from '../backend.ts';
import { errorText } from '../format.ts';
import { services } from '../session.ts';
import { Button } from '../ui/core.tsx';
import { Icon } from '../ui/icons.tsx';

type Step = { kind: 'email' } | { kind: 'code'; email: string } | { kind: 'enrol'; enrolment: TotpEnrolment | null } | { kind: 'challenge' };

const AUTH_TEXT: Record<string, string> = {
  otp_expired: 'that code has expired or isn\'t right. ask for a new one.',
  invalid_credentials: 'that code isn\'t right.',
  otp_disabled: 'that email doesn\'t have hq access.',
  signup_disabled: 'that email doesn\'t have hq access.',
  user_not_found: 'that email doesn\'t have hq access.',
  over_email_send_rate_limit: 'too many codes sent. wait a minute and try again.',
  over_request_rate_limit: 'too many tries. wait a minute and try again.',
  mfa_verification_failed: 'that code isn\'t right. check the time on your phone and try the newest code.',
  mfa_challenge_expired: 'that took too long. try the newest code.',
  captcha_failed: 'the bot check failed. reload and try again.',
};
const authText = (err: unknown) => AUTH_TEXT[(err as { code?: string })?.code ?? ''] ?? errorText(err);

function CodeInput({ value, onValue, label, autoFocus = true }: { value: string; onValue: (v: string) => void; label: string; autoFocus?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <div class="field">
      <label for="signin-code">{label}</label>
      <input
        ref={ref}
        id="signin-code"
        class="input input-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        pattern="[0-9]{6}"
        value={value}
        onInput={(e) => onValue(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
      />
    </div>
  );
}

export function SignIn({ initial, onDone }: { initial: AuthState | null; onDone: () => void }) {
  const { backend } = services();
  const [step, setStep] = useState<Step>(() =>
    !initial ? { kind: 'email' } : initial.hasTotp ? { kind: 'challenge' } : { kind: 'enrol', enrolment: null },
  );
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const captcha = useRef<HTMLDivElement>(null);

  // first-time set-up: fetch a QR code
  useEffect(() => {
    if (step.kind !== 'enrol' || step.enrolment) return;
    let live = true;
    backend.enrolTotp().then(
      (enrolment) => live && setStep({ kind: 'enrol', enrolment }),
      (err) => live && setError(authText(err)),
    );
    return () => {
      live = false;
    };
  }, [step]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(authText(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: Event) => {
    e.preventDefault();
    if (busy) return;
    if (step.kind === 'email') {
      const addr = email.trim().toLowerCase();
      if (!EMAIL_RE.test(addr)) return setError('enter your work email.');
      void run(async () => {
        await backend.sendCode(addr, () => captcha.current!);
        setCode('');
        setStep({ kind: 'code', email: addr });
      });
    } else if (step.kind === 'code') {
      if (!OTP_RE.test(code)) return setError('enter the 6-digit code from the email.');
      void run(async () => {
        await backend.verifyCode(step.email, code);
        const state = await backend.auth();
        setCode('');
        if (state?.aal === 'aal2') onDone();
        else setStep(state?.hasTotp ? { kind: 'challenge' } : { kind: 'enrol', enrolment: null });
      });
    } else {
      if (!OTP_RE.test(code)) return setError('enter the 6-digit code from your authenticator app.');
      void run(async () => {
        await backend.verifyTotp(code, step.kind === 'enrol' ? step.enrolment?.factorId : undefined);
        onDone();
      });
    }
  };

  return (
    <main class="signin">
      <div class="signin-card">
        <div class="signin-brand">
          <img src={froggy} alt="" width={88} height={88} />
          <div>
            <p class="signin-eyebrow">whoShowz</p>
            <h1 class="signin-title">hq</h1>
          </div>
        </div>
        <form onSubmit={submit} noValidate>
          {step.kind === 'email' ? (
            <>
              <p class="signin-lead">sign in with your work email. we'll send you a code.</p>
              <div class="field">
                <label for="signin-email">email</label>
                <input id="signin-email" class="input" type="email" autoComplete="email" value={email} autoFocus onInput={(e) => setEmail(e.currentTarget.value)} />
              </div>
              <div ref={captcha} class="captcha" />
              <Button type="submit" variant="primary" busy={busy} class="btn-block">send code</Button>
            </>
          ) : step.kind === 'code' ? (
            <>
              <p class="signin-lead">we sent a 6-digit code to <strong>{step.email}</strong>. it works for 10 minutes.</p>
              <CodeInput label="code from the email" value={code} onValue={setCode} />
              <Button type="submit" variant="primary" busy={busy} class="btn-block">continue</Button>
              <button type="button" class="link-btn" onClick={() => { setError(null); setStep({ kind: 'email' }); }}>use a different email</button>
            </>
          ) : step.kind === 'enrol' ? (
            <>
              <p class="signin-lead"><Icon name="shield" size={16} /> hq needs a second step. scan this with an authenticator app (Google Authenticator, 1Password, Authy…), then type the code it shows.</p>
              <div class="totp">
                {step.enrolment ? (
                  <>
                    <img class="totp-qr" src={step.enrolment.qr} alt="QR code for your authenticator app" width={176} height={176} />
                    <details class="totp-secret">
                      <summary>can't scan? type this key instead</summary>
                      <code>{step.enrolment.secret}</code>
                    </details>
                  </>
                ) : !error ? <span class="spinner" aria-label="preparing" /> : null}
              </div>
              <CodeInput label="code from your app" value={code} onValue={setCode} autoFocus={Boolean(step.enrolment)} />
              <Button type="submit" variant="primary" busy={busy} disabled={!step.enrolment} class="btn-block">turn on and continue</Button>
            </>
          ) : (
            <>
              <p class="signin-lead"><Icon name="shield" size={16} /> open your authenticator app and type the code for whoShowz hq.</p>
              <CodeInput label="code from your app" value={code} onValue={setCode} />
              <Button type="submit" variant="primary" busy={busy} class="btn-block">continue</Button>
              <p class="hint signin-help">lost your phone? an owner can reset your authenticator from settings → staff.</p>
            </>
          )}
          {error ? <p class="field-error signin-error" role="alert">{error}</p> : null}
        </form>
        {backend.kind === 'mock' ? (
          <p class="signin-demo">
            demo data: sign in as <code>owner@whoshowz.in</code> (or ops@, finance@, support@, viewer@). every code is <code>123456</code>.
          </p>
        ) : null}
        {step.kind !== 'email' ? (
          <button type="button" class="link-btn signin-out" onClick={() => void backend.signOut().then(() => location.reload())}>sign out</button>
        ) : null}
      </div>
    </main>
  );
}
