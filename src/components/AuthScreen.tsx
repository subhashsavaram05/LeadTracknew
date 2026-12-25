import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Mail, ShieldCheck, UserPlus } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { PWAInstallButton } from './PWAInstallButton';
import { apiRequest, ApiError } from '../lib/api';
import { signInWithGooglePopup } from '../lib/firebase';
import { isSupabaseConfigured } from '../lib/supabase';
import { sbSignInWithGoogle } from '../lib/supabase-backend';
import type { AuthUser } from '../lib/types';

interface AuthScreenProps {
  needsBootstrap: boolean;
  onAuthenticated: (user: AuthUser, notice?: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ needsBootstrap, onAuthenticated }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [loadDemoData, setLoadDemoData] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in right now.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        user: AuthUser;
        demoInfo: { accounts: string[]; message: string } | null;
      }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, mobile, loadDemoData }),
      });
      onAuthenticated(
        res.user,
        res.demoInfo
          ? 'Master Admin created and sample DO-A / DO-B / Agent team loaded.'
          : 'Master Admin account initialized.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Setup failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    setSubmitting(true);
    try {
      if (isSupabaseConfigured) {
        await sbSignInWithGoogle();
        return;
      }
      const cred = await signInWithGooglePopup();
      const idToken = await cred.user.getIdToken();
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/google', {
        method: 'POST',
        bearerToken: idToken,
      });
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Google sign-in was cancelled or could not be completed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#F4F7FB]">
      {/* Left Navy Editorial Panel */}
      <div className="relative bg-navy-900 text-white px-6 py-8 lg:w-[46%] lg:px-14 lg:py-12 flex flex-col justify-between overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-80 w-80 rounded-full bg-blue-600/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-28 -left-20 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl"
        />

        <div className="relative flex items-center justify-between gap-4">
          <BrandMark inverted size="lg" />
          <PWAInstallButton compact darkSurface />
        </div>

        <div className="relative my-10 lg:my-0 max-w-md">
          <h1 className="font-display text-3xl lg:text-4xl font-bold tracking-tight leading-tight text-balance">
            Track every lead, DO meeting, and monthly target in one place.
          </h1>
          <p className="mt-4 text-sm lg:text-base text-blue-100/80 leading-relaxed">
            Built for insurance field teams and Development Officers with strict team isolation, IST month-end accuracy, and offline mobile capture.
          </p>

          <dl className="mt-8 grid grid-cols-3 gap-4 border-t border-white/15 pt-6 text-left">
            <div>
              <dt className="text-xs text-blue-200/75">Access model</dt>
              <dd className="mt-1 font-display text-sm font-semibold text-white">3 Isolated Roles</dd>
            </div>
            <div>
              <dt className="text-xs text-blue-200/75">Time zone</dt>
              <dd className="mt-1 font-display text-sm font-semibold text-white">IST (UTC+5:30)</dd>
            </div>
            <div>
              <dt className="text-xs text-blue-200/75">Mobile ready</dt>
              <dd className="mt-1 font-display text-sm font-semibold text-white">Installable PWA</dd>
            </div>
          </dl>
        </div>

        <p className="relative hidden lg:block text-xs text-blue-200/60">
          Invite-only workspace. Contact your Master Admin or Development Officer for account access.
        </p>
      </div>

      {/* Right Authentication Form */}
      <div className="flex-1 flex items-center justify-center px-5 py-10 lg:px-14">
        <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 sm:p-8 shadow-sm">
          {needsBootstrap ? (
            <>
              <div className="flex items-center gap-2.5 text-blue-700 mb-2">
                <ShieldCheck className="w-5 h-5" />
                <span className="text-xs font-semibold tracking-wide">First-run setup</span>
              </div>
              <h2 className="font-display text-2xl font-bold text-slate-900">
                Create Master Admin
              </h2>
              <p className="mt-1.5 text-sm text-slate-600">
                No owner account exists yet. Set up the first Master Admin to lock initial access. Public sign-up is disabled.
              </p>

              <form onSubmit={handleBootstrap} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="setup-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Full Name
                  </label>
                  <input
                    id="setup-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Srinivas Rao"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="setup-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Work Email
                  </label>
                  <input
                    id="setup-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@leadtrack.demo"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="setup-mobile" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Mobile (optional)
                  </label>
                  <input
                    id="setup-mobile"
                    type="tel"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="9848012345"
                    className="w-full h-11 rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="setup-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Password (min 8 characters)
                  </label>
                  <div className="relative">
                    <input
                      id="setup-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="w-full h-11 rounded-lg border border-slate-300 pl-3.5 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-700"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={loadDemoData}
                    onChange={(e) => setLoadDemoData(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span>
                    <strong className="text-slate-900">Load sample dummy data</strong> (DO-A, DO-B, Agents A1/A2/B1, stages, 22 leads, visits, meetings &amp; IST targets using this same password for demo logins).
                  </span>
                </label>

                {error && (
                  <p role="alert" className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-sm font-semibold text-white transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{submitting ? 'Setting up…' : 'Initialize LeadTrack'}</span>
                </button>
              </form>
            </>
          ) : (
            <>
              <h2 className="font-display text-2xl font-bold text-slate-900">Sign in to LeadTrack</h2>
              <p className="mt-1.5 text-sm text-slate-600">
                Use your assigned credentials. There is no public sign-up.
              </p>

              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@leadtrack.demo"
                      className="w-full h-11 rounded-lg border border-slate-300 pl-10 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full h-11 rounded-lg border border-slate-300 pl-10 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-700"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {error && (
                  <p role="alert" className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {submitting ? 'Signing in…' : 'Sign in'}
                </button>
              </form>
            </>
          )}

          <div className="mt-6">
            <div className="relative flex items-center py-2">
              <div className="flex-grow border-t border-slate-200" />
              <span className="shrink-0 mx-3 text-xs text-slate-500">or</span>
              <div className="flex-grow border-t border-slate-200" />
            </div>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={submitting}
              className="mt-2 w-full h-11 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-sm font-semibold text-slate-800 transition-colors inline-flex items-center justify-center gap-2.5 cursor-pointer"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              <span>Continue with Google</span>
            </button>
          </div>

          <p className="mt-6 text-center text-xs text-slate-500">
            {isSupabaseConfigured
              ? 'Connected to Supabase Auth & PostgreSQL RLS. Invite-only access.'
              : 'Role-based access enforced server-side. Dummy data only.'}
          </p>
        </div>
      </div>
    </div>
  );
};
