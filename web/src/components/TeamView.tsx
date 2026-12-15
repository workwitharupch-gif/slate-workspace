import { useEffect, useState, type FormEvent } from "react";
import { Trash2, UserPlus, Users } from "lucide-react";
import { api } from "../lib/api";
import type { User } from "../lib/types";

export function TeamView({ currentUser }: { currentUser: User }) {
  const [members, setMembers] = useState<User[]>([]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [teamMsg, setTeamMsg] = useState("");
  const [teamErr, setTeamErr] = useState("");

  async function loadTeam() {
    try {
      const res = await api.listTeam();
      setMembers(res.members);
    } catch (err) {
      setTeamErr(err instanceof Error ? err.message : "Failed to load team");
    }
  }

  useEffect(() => {
    loadTeam();
  }, []);

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    setTeamErr("");
    setTeamMsg("");
    try {
      await api.addTeamMember({
        email: email.trim(),
        password,
        name: name.trim() || undefined,
        role,
      });
      setTeamMsg(`Login created for ${email.trim()}. Share their email & password to sign in.`);
      setEmail("");
      setName("");
      setPassword("");
      await loadTeam();
    } catch (err) {
      setTeamErr(err instanceof Error ? err.message : "Failed to create login");
    }
  }

  async function handleResetPassword(member: User) {
    const nextPw = prompt(`Set a new password for ${member.email}:`);
    if (!nextPw || nextPw.length < 4) return;
    await api.updateTeamMember(member.id, { password: nextPw });
    setTeamMsg(`Password updated for ${member.email}.`);
  }

  async function handleRemoveMember(member: User) {
    if (!confirm(`Remove ${member.email} from the workspace?`)) return;
    await api.removeTeamMember(member.id);
    await loadTeam();
  }

  return (
    <div className="max-w-[860px] mx-auto px-8 py-8 space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <Users className="w-6 h-6 text-[#55544F]" />
          <h1 className="text-[26px] font-bold tracking-tight text-[#1F1F1D]">Team Access</h1>
        </div>
        <p className="text-[14px] text-[#787774] mt-1">
          Invite teammates by creating their Email ID and Password login directly—no extra sign-up
          required.
        </p>
      </div>

      <div className="bg-white border border-[#E8E8E5] rounded-xl p-6 space-y-5">
        <div className="divide-y divide-[#EFEFEC] border-b border-[#EFEFEC]">
          {members.map((m) => (
            <div key={m.id} className="py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-[#1F1F1D] truncate">{m.email}</div>
                <div className="text-[12px] text-[#8E8D89]">{m.name}</div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-[11.5px] font-medium bg-[#F3F3F0] text-[#55544F] border border-[#E4E4E0] rounded-full px-2.5 py-0.5 capitalize">
                  {m.role}
                </span>
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[12px] text-[#1D7442]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22A055]" /> Active
                </span>
                {currentUser.role === "admin" && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleResetPassword(m)}
                      className="text-[12px] px-2.5 py-1 border border-[#E2E2DE] hover:bg-[#F7F7F5] rounded-md text-[#55544F] cursor-pointer"
                    >
                      Reset PW
                    </button>
                    {m.id !== currentUser.id && (
                      <button
                        onClick={() => handleRemoveMember(m)}
                        className="p-1.5 text-[#9B9A97] hover:text-[#B42318] rounded-md cursor-pointer"
                        title="Remove member"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {currentUser.role === "admin" && (
          <form onSubmit={handleAddMember} className="space-y-3">
            <div className="text-[13px] font-semibold text-[#1F1F1D] flex items-center gap-1.5">
              <UserPlus className="w-4 h-4 text-[#787774]" /> Add Team Member
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_108px_auto] gap-2.5">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="w-full min-w-0 text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
              />
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name (optional)"
                className="w-full min-w-0 text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
              />
              <input
                type="text"
                required
                minLength={4}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Set password"
                className="w-full min-w-0 text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as "member" | "admin")}
                className="w-full min-w-0 text-[13.5px] border border-[#E2E2DE] rounded-lg px-2.5 py-2 bg-white"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
              <button
                type="submit"
                className="px-4 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg whitespace-nowrap cursor-pointer shrink-0"
              >
                Create Login
              </button>
            </div>
            {teamMsg && (
              <div className="text-[12.5px] text-[#1D7442] bg-[#E6F6EC] border border-[#BCE6CB] rounded-lg px-3 py-2">
                {teamMsg}
              </div>
            )}
            {teamErr && (
              <div className="text-[12.5px] text-[#B42318] bg-[#FDECEC] border border-[#F7C6C6] rounded-lg px-3 py-2">
                {teamErr}
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
