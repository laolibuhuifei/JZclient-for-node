// 本地版未启用：这是「家长端 node 版账号」页（云端登录 / 积分 / 官方 AI / 插件市场）。
// 本地版不登录云端也能完整使用，App.tsx 里已不再挂载本页面，导航也去掉了入口。
// 代码保留是为了以后想恢复云端增强时能直接接回去 —— 删掉不影响构建。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, CalendarCheck, CheckCircle2, Coins, ExternalLink, LogOut,
  RefreshCw, ServerCog, Sparkles, Upload, UserRound,
} from 'lucide-react';
import { api, post } from '../lib/api';
import { useApp } from '../context/AppContext';
import { Badge, Button, Card, ErrorState, Field, Input, LoadingState, PageHeader, Skeleton, Textarea, toast } from '../components/ui';
import { errorText, externalUrl } from '../components/extensions/utils';
import './hub-md3.css';

// 家长端 node 版账号。
//
// 这一页的存在前提是「登录是可选的」：
//   不登录 → 本地版全部功能照常（连手表、聊天、定位、自己装插件）
//   登录   → 多出官方 AI、插件市场、每日签到、插件投稿、个人信息
// 所以未登录时这里不能摆一个「必须登录」的墙，只能是一张「可以登录」的邀请。

type HubAi = { ready: boolean; claimed: boolean; expiresAt: number; model: string };
type HubState = {
  loggedIn: boolean; email: string; nickname: string; credits: number; baseUrl: string;
  skipped: boolean; ai: HubAi;
};
type QuizOption = string;
type QuizQuestion = { id: number; kind: string; question: string; options: QuizOption[] } | null;
type Quiz = {
  enabled: boolean; day: string; balance: number; rewardMin: number; rewardMax: number;
  leftAttempts: number; leftSkips: number; correct: boolean; reward: number;
  question: QuizQuestion; done: boolean; exhausted: boolean; noQuestions: boolean;
} | null;

const EMPTY_STATE: HubState = {
  loggedIn: false, email: '', nickname: '', credits: 0, baseUrl: '', skipped: false,
  ai: { ready: false, claimed: false, expiresAt: 0, model: '' },
};

function fmtDay(ts: number) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); } catch { return '—'; }
}

export default function HubPage() {
  const { navigate, refreshAll } = useApp();
  const [state, setState] = useState<HubState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const next = await api<HubState>('/api/hub', { timeoutMs: 20000 });
      setState({ ...EMPTY_STATE, ...next, ai: { ...EMPTY_STATE.ai, ...(next?.ai || {}) } });
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function run(key: string, task: () => Promise<any>, done?: string) {
    if (busy) return;
    setBusy(key);
    try {
      await task();
      if (done) toast(done, 'success');
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy('');
    }
  }

  if (loading) return <div className="stack"><LoadingState text="正在读取账号状态…" /></div>;
  if (error && !state.loggedIn) {
    // 连本地服务都读不到才走这里（不是平台连不上 —— 那在登录表单里报）
    return <div className="stack"><ErrorState error={error} onRetry={load} /></div>;
  }

  return <div className="stack hub-page">
    <PageHeader
      title="家长端 node 版账号"
      description={state.loggedIn
        ? '已登录。官方 AI、插件市场、每日签到都可以用了。'
        : '登录后可以用官方 AI、插件市场、每日签到和插件投稿。不登录也能正常用本地全部功能。'}
      actions={state.loggedIn
        ? <Button variant="secondary" disabled={!!busy} onClick={() => run('reload', async () => { await load(); await refreshAll(); }, '已刷新')}><RefreshCw size={18} />刷新</Button>
        : undefined}
    />

    {state.loggedIn
      ? <AccountPanel state={state} busy={busy} run={run} reload={load} navigate={navigate} refreshAll={refreshAll} onState={setState} />
      : <LoginPanel state={state} busy={busy} run={run} onState={setState} navigate={navigate} reload={load} />}
  </div>;
}

// ---------- 未登录：一张邀请卡，不是一堵墙 ----------

function LoginPanel({ state, busy, run, onState, navigate, reload }: {
  state: HubState; busy: string;
  run: (key: string, task: () => Promise<any>, done?: string) => Promise<void>;
  onState: (s: HubState) => void; navigate: (page: string) => void; reload: () => Promise<void>;
}) {
  const [email, setEmail] = useState(state.email || '');
  const [password, setPassword] = useState('');
  const [baseUrl, setBaseUrl] = useState(state.baseUrl || '');
  const registerUrl = externalUrl((state.baseUrl || '') + '/register');

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() || !password) { toast('请输入邮箱和密码', 'error'); return; }
    void run('login', async () => {
      const next = await post<HubState>('/api/hub/login', {
        email: email.trim(), password, baseUrl: baseUrl.trim() || undefined,
      }, { timeoutMs: 30000 });
      onState({ ...EMPTY_STATE, ...next, ai: { ...EMPTY_STATE.ai, ...(next?.ai || {}) } });
      setPassword('');
      toast('登录成功', 'success');
      // 登录后 AI 页/插件页的可用状态会变，让全局数据跟着刷一遍
      window.setTimeout(() => { void reload(); }, 0);
    });
  }

  return <div className="hub-login-grid">
    <Card className="hub-login-card">
      <div className="hub-login-heading">
        <span className="hub-login-icon" aria-hidden="true"><UserRound size={26} strokeWidth={1.7} /></span>
        <div>
          <h2>登录账号</h2>
          <p className="muted">用家长端 node 版账号登录，解锁官方 AI 和插件市场。</p>
        </div>
      </div>
      <form className="hub-login-form" onSubmit={submit} noValidate>
        <Field label="邮箱">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com" autoComplete="username" disabled={!!busy} />
        </Field>
        <Field label="密码">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            placeholder="账号密码" autoComplete="current-password" disabled={!!busy} />
        </Field>
        <Button type="submit" loading={busy === 'login'} disabled={!!busy}>
          登录 <ArrowRight size={17} />
        </Button>
      </form>
      <p className="hub-login-note">
        还没有账号？{registerUrl
          ? <a href={registerUrl} target="_blank" rel="noopener noreferrer">去官网注册 <ExternalLink size={14} /></a>
          : '可以先在官网注册一个。'}
      </p>
      <details className="hub-advanced">
        <summary><ServerCog size={15} />平台地址</summary>
        <Field label="服务端地址" hint="自建平台或内网调试时改这里，留空用官方地址。">
          <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://jz.laolibuhuifei.com" autoComplete="off" disabled={!!busy} />
        </Field>
      </details>
    </Card>

    <Card className="hub-skip-card">
      <div className="hub-skip-heading">
        <h2>不登录也能用</h2>
        <Badge tone="info">本地版</Badge>
      </div>
      <ul className="hub-skip-list">
        <li><CheckCircle2 size={16} />连接手表、聊天、定位、设备设置</li>
        <li><CheckCircle2 size={16} />自己上传 ZIP 插件，本地安装</li>
        <li><CheckCircle2 size={16} />自带 AI 密钥（OpenAI 兼容接口）</li>
      </ul>
      <p className="muted">登录只是多出官方 AI、插件市场、签到和投稿，不会替掉上面任何一项。</p>
      <Button
        variant="secondary"
        disabled={!!busy}
        onClick={() => {
          // 先把「跳过」写进本地配置，再走。
          // 只跳转不落盘的话，下次启动又会被引导回这一页 —— 用户会以为按钮没生效。
          void run('skip', async () => {
            await post('/api/hub/skip', {});
            navigate('home');
          });
        }}
      >
        先不登录，直接使用 <ArrowRight size={17} />
      </Button>
    </Card>
  </div>;
}

// ---------- 已登录：个人信息 + 签到 + 官方 AI + 投稿 ----------

function AccountPanel({ state, busy, run, reload, navigate, refreshAll, onState }: {
  state: HubState; busy: string;
  run: (key: string, task: () => Promise<any>, done?: string) => Promise<void>;
  reload: () => Promise<void>;
  navigate: (page: string) => void;
  refreshAll: () => Promise<void>;
  onState: (s: HubState) => void;
}) {
  return <>
    <Card className="hub-profile-card">
      <div className="hub-profile-grid">
        <div className="hub-profile-main">
          <span className="hub-avatar" aria-hidden="true"><UserRound size={24} strokeWidth={1.7} /></span>
          <div>
            <h2>{state.nickname || state.email || '我的账号'}</h2>
            <p className="muted">{state.email}</p>
          </div>
        </div>
        <div className="hub-stat">
          <span className="hub-stat-label"><Coins size={16} />积分</span>
          <strong>{state.credits}</strong>
        </div>
        <div className="hub-stat">
          <span className="hub-stat-label">平台</span>
          <span className="hub-stat-value">{state.baseUrl.replace(/^https?:\/\//, '')}</span>
        </div>
        <Button variant="secondary" disabled={!!busy} loading={busy === 'logout'}
          onClick={() => run('logout', async () => {
            const next = await post<HubState>('/api/hub/logout', {}, { timeoutMs: 20000 });
            onState({ ...EMPTY_STATE, ...next, ai: { ...EMPTY_STATE.ai, ...(next?.ai || {}) } });
            await refreshAll();
          }, '已退出登录')}>
          <LogOut size={17} />退出登录
        </Button>
      </div>
    </Card>

    <div className="hub-panel-grid">
      <QuizCard busy={busy} run={run} onCredits={(n) => onState({ ...state, credits: n })} />
      <AiCard state={state} busy={busy} run={run} onState={onState} reload={reload} />
    </div>

    <SubmitCard busy={busy} run={run} />

    <Card className="hub-market-card">
      <div className="hub-market-row">
        <div>
          <h2>插件市场</h2>
          <p className="muted">浏览、安装别人做好的插件，也可以把自己的投稿上去。</p>
        </div>
        <Button onClick={() => navigate('plugins')}>去插件市场 <ArrowRight size={17} /></Button>
      </div>
    </Card>
  </>;
}

function QuizCard({ busy, run, onCredits }: {
  busy: string;
  run: (key: string, task: () => Promise<any>, done?: string) => Promise<void>;
  onCredits: (n: number) => void;
}) {
  const [quiz, setQuiz] = useState<Quiz>(null);
  const [answer, setAnswer] = useState('');
  const [loading, setLoading] = useState(true);
  const [explain, setExplain] = useState('');

  const load = useCallback(async () => {
    try {
      const d = await api<{ quiz: Quiz }>('/api/hub/quiz', { timeoutMs: 20000 });
      setQuiz(d?.quiz || null);
      if (d?.quiz && d.quiz.balance != null) onCredits(d.quiz.balance);
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setLoading(false);
    }
  }, [onCredits]);

  useEffect(() => { void load(); }, [load]);

  function submit() {
    if (!answer.trim()) { toast('先选一个答案或填一下', 'error'); return; }
    void run('quiz', async () => {
      const d = await api<any>('/api/hub/quiz', { method: 'POST', body: { answer }, timeoutMs: 20000 });
      if (d?.quiz) setQuiz(d.quiz);
      if (d?.balance != null) onCredits(d.balance);
      setExplain(d?.explain || '');
      setAnswer('');
      if (d?.correct) toast(`答对了，+${d.reward} 积分`, 'success');
      else if (d?.exhausted) toast('今天的机会用完了，明天再来', 'error');
      else toast('答错了，再想想', 'error');
    });
  }

  function skip() {
    void run('quiz-skip', async () => {
      const d = await api<any>('/api/hub/quiz', { method: 'POST', body: { skip: true }, timeoutMs: 20000 });
      if (d?.quiz) setQuiz(d.quiz);
      setExplain('');
      setAnswer('');
    });
  }

  const q = quiz?.question || null;

  return <Card className="hub-quiz-card">
    <div className="hub-card-heading">
      <span className="hub-card-icon" aria-hidden="true"><CalendarCheck size={22} strokeWidth={1.7} /></span>
      <div><h2>每日签到</h2><p className="muted">{quiz ? `答对一题得 ${quiz.rewardMin}–${quiz.rewardMax} 积分` : '正在读取…'}</p></div>
      {quiz?.correct && <Badge tone="success">今日已完成</Badge>}
    </div>
    {loading ? <Skeleton /> : !quiz || !quiz.enabled
      ? <p className="muted">平台暂时没开每日签到。</p>
      : quiz.done || quiz.correct
        ? <p className="hub-quiz-done">今天已经答对了{q && quiz.reward ? `，拿到 ${quiz.reward} 积分` : ''}。明天再来。</p>
        : !q
          ? <p className="muted">{quiz.noQuestions ? '题库是空的，等管理员加题。' : '今天没有可答的题。'}</p>
          : <>
            <p className="hub-quiz-question">{q.question}</p>
            {q.kind === 'choice' && q.options.length
              ? <div className="hub-quiz-options">{q.options.map((opt, i) => (
                <label key={i} className={`hub-quiz-option ${answer === opt ? 'selected' : ''}`}>
                  <input type="radio" name="hub-quiz" value={opt} checked={answer === opt}
                    onChange={() => setAnswer(opt)} disabled={!!busy} />
                  <span>{opt}</span>
                </label>
              ))}</div>
              : <Input value={answer} onChange={(e) => setAnswer(e.target.value)}
                placeholder="填你的答案" disabled={!!busy} />}
            {explain && <p className="hub-quiz-explain">{explain}</p>}
            <div className="hub-quiz-actions">
              <Button disabled={!!busy} loading={busy === 'quiz'} onClick={submit}>提交答案</Button>
              {quiz.leftSkips > 0 && <Button variant="ghost" disabled={!!busy} loading={busy === 'quiz-skip'} onClick={skip}>换一道（还剩 {quiz.leftSkips} 次）</Button>}
            </div>
            <p className="muted hub-quiz-meta">今天还剩 {quiz.leftAttempts} 次机会</p>
          </>}
  </Card>;
}

function AiCard({ state, busy, run, onState, reload }: {
  state: HubState; busy: string;
  run: (key: string, task: () => Promise<any>, done?: string) => Promise<void>;
  onState: (s: HubState) => void;
  reload: () => Promise<void>;
}) {
  const ready = state.ai.ready;
  const claimed = state.ai.claimed;

  function claim() {
    void run('ai-claim', async () => {
      const d = await api<any>('/api/hub/ai/claim', { method: 'POST', timeoutMs: 30000 });
      if (d?.state) onState({ ...EMPTY_STATE, ...d.state, ai: { ...EMPTY_STATE.ai, ...(d.state.ai || {}) } });
      toast('官方 AI 已就绪', 'success');
      await reload();
    });
  }

  function release() {
    void run('ai-release', async () => {
      const next = await post<HubState>('/api/hub/ai/release', {}, { timeoutMs: 20000 });
      onState({ ...EMPTY_STATE, ...next, ai: { ...EMPTY_STATE.ai, ...(next?.ai || {}) } });
      toast('已停用官方 AI，回落到自带密钥配置', 'success');
    });
  }

  return <Card className="hub-ai-card">
    <div className="hub-card-heading">
      <span className="hub-card-icon" aria-hidden="true"><Sparkles size={22} strokeWidth={1.7} /></span>
      <div><h2>官方 AI</h2><p className="muted">按量从积分里扣，不用自己填密钥。</p></div>
      <Badge tone={ready ? 'success' : claimed ? 'warning' : 'neutral'}>
        {ready ? '使用中' : claimed ? '已过期' : '未领取'}
      </Badge>
    </div>
    {ready
      ? <>
        <p className="hub-ai-line">模型：<code>{state.ai.model || '默认'}</code></p>
        <p className="hub-ai-line">有效期至：{fmtDay(state.ai.expiresAt)}</p>
        <div className="hub-ai-actions">
          <Button variant="secondary" disabled={!!busy} loading={busy === 'ai-claim'} onClick={claim}>重新领取</Button>
          <Button variant="ghost" disabled={!!busy} loading={busy === 'ai-release'} onClick={release}>停用，改用自己的密钥</Button>
        </div>
      </>
      : <>
        <p className="muted">领取后会自动配好接口地址和令牌，AI 助手页可以直接用。</p>
        <Button disabled={!!busy} loading={busy === 'ai-claim'} onClick={claim}>
          {claimed ? '重新领取凭据' : '领取官方 AI 凭据'}
        </Button>
      </>}
  </Card>;
}

function SubmitCard({ busy, run }: {
  busy: string;
  run: (key: string, task: () => Promise<any>, done?: string) => Promise<void>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);

  function submit() {
    if (!file) { toast('先选一个 .zip 插件包', 'error'); return; }
    void run('submit', async () => {
      // 插件名、版本、作者、简介全部由包里的 plugin.json 决定 ——
      // 平台不接受外面传的元信息，所以这里只需要把文件名带过去。
      const qs = new URLSearchParams({ filename: file.name });
      await api('/api/hub/plugins/submit?' + qs.toString(), {
        method: 'POST', body: file,
        headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: 120000,
      });
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      toast('已提交，等管理员审核通过后就会出现在市场里', 'success');
    });
  }

  return <Card className="hub-submit-card">
    <div className="hub-card-heading">
      <span className="hub-card-icon" aria-hidden="true"><Upload size={22} strokeWidth={1.7} /></span>
      <div><h2>投稿插件</h2><p className="muted">审核通过后会上架插件市场，所有人都能装。</p></div>
    </div>
    <div className="hub-submit-grid">
      <Field label="插件包" hint="插件名、版本、作者都写在包里的 plugin.json 里，不用在这里填。">
        <input ref={fileRef} type="file" accept=".zip,application/zip" disabled={!!busy}
          onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </Field>
    </div>
    <Button disabled={!!busy || !file} loading={busy === 'submit'} onClick={submit}><Upload size={18} />提交审核</Button>
  </Card>;
}
