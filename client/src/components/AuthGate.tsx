import { FormEvent, ReactNode, useState } from "react";
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";

type Session = { email: string; name: string };

export default function AuthGate({ children }: { children: ReactNode }) {
  const me = trpc.auth.me.useQuery();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const login = trpc.auth.login.useMutation({ onSuccess: () => { me.refetch(); toast.success("Вход выполнен", { description: "Добро пожаловать в Finova" }); }, onError: e => toast.error(e.message) });
  const register = trpc.auth.register.useMutation({ onSuccess: () => { me.refetch(); toast.success("Аккаунт создан", { description: "Профиль сохранён в защищённом хранилище" }); }, onError: e => toast.error(e.message) });

  if (me.isLoading) return <div className="auth-screen"><div className="auth-panel"><p className="eyebrow">FINOVA</p><h1>Проверяем сессию…</h1></div></div>;
  if (me.data) return <>{children}</>;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === "register") register.mutate({ email, password, name });
    else login.mutate({ email, password });
  }
  const pending = login.isPending || register.isPending;
  return <div className="auth-screen"><div className="auth-decoration"><div className="auth-orbit one"/><div className="auth-orbit two"/><div className="auth-decoration-copy"><span className="brand-mark">F</span><div className="auth-ribbon">ΟΙΚΟΣ · FINOVA</div><h2>Капитал,<br/><i>достойный щита.</i></h2><p>Новости рынка, AI-анализ и управление капиталом в одном современном пространстве.</p><div className="auth-seal"><span>Φ</span><small>СЕВЕРНАЯ<br/>СЕССИЯ</small></div></div></div><div className="auth-panel"><div className="auth-brand"><span className="brand-mark">F</span><b>finova</b><span>capital atelier</span></div><div className="auth-heading"><span className="eyebrow">PERSONAL FINANCE · 01</span><h1>{mode === "login" ? "С возвращением" : "Создать аккаунт"}</h1><p>{mode === "login" ? "Войдите, чтобы продолжить работу с портфелем." : "Ваш профиль будет сохранён в защищённом серверном хранилище."}</p></div><form onSubmit={submit}>{mode === "register" && <label>Имя и фамилия<input value={name} onChange={e => setName(e.target.value)} placeholder="Иван Петров" required /></label>}<label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" required /></label><label>Пароль<div className="password-field"><input type={showPassword ? "text" : "password"} value={password} onChange={e => setPassword(e.target.value)} placeholder="Минимум 6 символов" minLength={6} required/><button type="button" onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div></label><button className="auth-submit" type="submit" disabled={pending}>{pending ? "Проверяем…" : mode === "login" ? "Войти в Finova" : "Создать аккаунт"}<ArrowRight size={17}/></button></form><div className="auth-switch">{mode === "login" ? "Ещё нет аккаунта?" : "Уже есть аккаунт?"}<button onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Зарегистрироваться" : "Войти"}</button></div><div className="auth-security"><ShieldCheck size={16}/><span><b>Серверная сессия</b><small>Пароль хранится только в виде scrypt-хеша</small></span></div><div className="auth-note"><LockKeyhole size={14}/>OAuth и восстановление пароля подключаются следующим этапом</div></div></div>;
}
