import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import { Lock, Mail } from 'lucide-react';
import { BrandLogo } from '../../components/ui/BrandLogo';
import { Button } from '../../components/ui/Button';
import {
  apiRequest,
  ApiRequestError,
  setStaffAuthSession,
  type StaffUser,
} from '../../lib/api';

export function AdminLoginPage() {
  const navigate = useNavigate();
  const reducedMotion = useReducedMotion();
  const [email, setEmail] = useState('admin@restaurant.local');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiRequest<{ accessToken: string; user: StaffUser }>(
        '/api/v1/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        },
      );
      setStaffAuthSession(data.accessToken, data.user);
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-ivory lg:grid-cols-2">
      {/* Left Luxury Editorial Panel */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-espresso p-12 text-ivory lg:flex">
        <div>
          <span className="inline-block rounded-full border border-antique-gold/50 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-gold-champagne">
            Hospitality Command
          </span>
          <div className="mt-7 flex items-center gap-5">
            <BrandLogo size="xl" />
            <div className="flex flex-col justify-center">
              <h1 className="font-serif text-[2.75rem] font-semibold leading-[1.05] tracking-tight text-ivory">
                FoodForest
              </h1>
              <p className="mt-1.5 text-xs font-medium uppercase tracking-[0.24em] text-gold-champagne">
                Management Suite
              </p>
            </div>
          </div>
          <p className="mt-5 max-w-md text-base leading-relaxed text-champagne/85">
            Curated culinary operations, individual per-table QR ordering, and transparent cash
            &amp; card settlement—designed with editorial precision.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-4 border-t border-walnut/50 pt-8">
          <div>
            <p className="font-serif text-2xl font-semibold text-gold-champagne">Per-Table</p>
            <p className="mt-1 text-xs text-champagne/75">Unique QR Per Table</p>
          </div>
          <div>
            <p className="font-serif text-2xl font-semibold text-gold-champagne">INR ₹</p>
            <p className="mt-1 text-xs text-champagne/75">Cash &amp; Card Ledger</p>
          </div>
          <div>
            <p className="font-serif text-2xl font-semibold text-gold-champagne">RBAC</p>
            <p className="mt-1 text-xs text-champagne/75">Staff Role Verification</p>
          </div>
        </div>
      </div>

      {/* Right Sign-In Form */}
      <div className="flex items-center justify-center p-6 sm:p-12">
        <motion.div
          initial={reducedMotion ? undefined : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="w-full max-w-md rounded-2xl border border-champagne bg-cream/70 p-8 shadow-editorial"
        >
          <div className="mb-6 flex items-center gap-3.5 border-b border-champagne pb-5">
            <BrandLogo size="lg" />
            <div className="flex flex-col justify-center">
              <p className="font-serif text-2xl font-semibold leading-none tracking-tight text-espresso">
                FoodForest
              </p>
              <p className="mt-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-gold-text">
                Management Suite
              </p>
            </div>
          </div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">
            Staff Portal
          </p>
          <h2 className="mt-2 font-serif text-3xl font-semibold text-espresso">Sign In</h2>
          <p className="mt-1 text-sm text-walnut">
            Use your restaurant staff credentials to manage menus, tables, orders, and bills.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-5 rounded-xl border border-burgundy/30 bg-burgundy/10 px-4 py-3 text-sm font-medium text-burgundy"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-5">
            <div>
              <label htmlFor="staff-email" className="block text-sm font-semibold text-espresso">
                Email Address
              </label>
              <div className="relative mt-1.5">
                <Mail className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-walnut" />
                <input
                  id="staff-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-11 w-full rounded-xl border border-champagne bg-ivory pl-10 pr-4 text-sm text-espresso placeholder:text-walnut/60"
                  placeholder="admin@restaurant.local"
                />
              </div>
            </div>

            <div>
              <label htmlFor="staff-password" className="block text-sm font-semibold text-espresso">
                Password
              </label>
              <div className="relative mt-1.5">
                <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-walnut" />
                <input
                  id="staff-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-11 w-full rounded-xl border border-champagne bg-ivory pl-10 pr-4 text-sm text-espresso placeholder:text-walnut/60"
                  placeholder="Enter your password"
                />
              </div>
            </div>

            <Button type="submit" isLoading={loading} className="w-full" size="lg">
              Sign In to Dashboard
            </Button>
          </form>

          <div className="mt-6 border-t border-champagne pt-5 text-center">
            <Link
              to="/dine"
              className="text-sm font-semibold text-gold-text hover:underline"
            >
              Go to Customer QR Dining Menu →
            </Link>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
