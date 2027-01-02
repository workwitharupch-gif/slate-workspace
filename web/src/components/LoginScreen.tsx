import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import type { User } from "../lib/types";
import { Lock, Mail, ArrowRight } from "lucide-react";

export function LoginScreen({ onSuccess }: { onSuccess: (user: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await api.login(email.trim(), password);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F7F5] flex flex-col items-center justify-center px-4">
      <div className="w-full max-w-[390px] bg-white border border-[#E8E8E5] rounded-2xl shadow-[0_2px_12px_rgba(0,0,0,0.03)] p-8">
        <div className="flex items-center gap-2.5 mb-7">
          <div className="w-8 h-8 rounded-lg bg-[#1F1F1D] text-white flex items-center justify-center font-bold text-sm tracking-tight">
            S
          </div>
          <div>
            <div className="font-semibold text-[15px] leading-tight text-[#1F1F1D]">Slate</div>
            <div className="text-[12px] text-[#787774]">Content & AI Agent Workspace</div>
          </div>
        </div>

        <h1 className="text-[22px] font-semibold tracking-tight text-[#1F1F1D] mb-1">
          Sign in to workspace
        </h1>
        <p className="text-[13.5px] text-[#787774] mb-6">
          Enter the email ID and password provided by your workspace admin.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
              Email address
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-[#9B9A97] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="w-full pl-9 pr-3 py-2.5 text-[14px] bg-white border border-[#E2E2DE] rounded-lg focus:outline-none focus:border-[#1F1F1D] transition"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-[#9B9A97] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full pl-9 pr-3 py-2.5 text-[14px] bg-white border border-[#E2E2DE] rounded-lg focus:outline-none focus:border-[#1F1F1D] transition"
              />
            </div>
          </div>

          {error && (
            <div className="text-[13px] text-[#B42318] bg-[#FDECEC] border border-[#F7C6C6] rounded-lg px-3 py-2 break-words">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 bg-[#1F1F1D] hover:bg-[#333330] disabled:opacity-60 text-white text-[14px] font-medium py-2.5 rounded-lg transition cursor-pointer"
          >
            {loading ? "Signing in..." : "Continue"}
            {!loading && <ArrowRight className="w-4 h-4" />}
          </button>
        </form>
      </div>
      <p className="mt-5 text-[12px] text-[#9B9A97]">
        Private team workspace · Powered by Netlify & Cloudflare
      </p>
    </div>
  );
}
