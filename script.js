// ============================================================
// MyFirstApp STEP 7
// 新DB構造：profiles / settings / accounts / categories /
// transactions / special_expenses に完全移行
// ============================================================

const loginScreen = document.getElementById("loginScreen");
const appScreen = document.getElementById("appScreen");
const loginEmail = document.getElementById("loginEmail");
const loginPassword = document.getElementById("loginPassword");
const loginButton = document.getElementById("loginButton");
const loginError = document.getElementById("loginError");
const logoutButton = document.getElementById("logoutButton");

const state = {
    user: null,
    settings: { payday_day: 25, living_budget: 0, savings_balance: 0 },
    accounts: [],
    categories: [],
    allCategories: [],
    transactions: [],
    transfers: [],
    specialExpenses: [],
    transactionType: "expense",
    editingTransactionId: null,
    editingTransferId: null,
    editingSpecialId: null,
    specialDisplayMode: "cycle"
};

const $ = (id) => document.getElementById(id);
const yen = (value) => Number(value || 0).toLocaleString("ja-JP");
const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

function todayString() {
    const d = new Date();
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
}

function showLoginScreen() {
    loginScreen.classList.remove("hidden");
    appScreen.classList.add("hidden");
}

function showAppScreen() {
    loginScreen.classList.add("hidden");
    appScreen.classList.remove("hidden");
}

async function getUser() {
    const { data, error } = await mySupabase.auth.getUser();
    if (error) throw error;
    if (!data.user) throw new Error("ログインユーザーを取得できませんでした。");
    return data.user;
}

function requireCurrentUserId() {
    const userId = state.user?.id;
    if (!userId) throw new Error("ログインユーザーを確認できませんでした。");
    return userId;
}

async function login() {
    loginError.textContent = "";
    const email = loginEmail.value.trim();
    const password = loginPassword.value;

    if (!email || !password) {
        loginError.textContent = "IDとパスワードを入力してください。";
        return;
    }

    loginButton.disabled = true;
    loginButton.textContent = "ログイン中…";

    try {
        const { data, error } = await mySupabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (!data.session) throw new Error("ログインセッションを取得できませんでした。");

        loginPassword.value = "";
        showAppScreen();
        await initializeApp();
    } catch (error) {
        console.error(error);
        loginError.textContent = "ログインエラー: " + error.message;
    } finally {
        loginButton.disabled = false;
        loginButton.textContent = "ログイン";
    }
}

async function logout() {
    try {
        await mySupabase.auth.signOut();
        state.user = null;
        showLoginScreen();
        loginEmail.value = "";
        loginPassword.value = "";
    } catch (error) {
        console.error(error);
        alert("ログアウトできませんでした。\n" + error.message);
    }
}

async function initializeApp() {
    state.user = await getUser();
    await Promise.all([
        loadSettings(),
        loadAccounts(),
        loadCategories(),
        loadTransactions(),
        loadTransfers(),
        loadSpecialExpenses()
    ]);
    populateTransactionForm();
    populateSettings();
    renderAll();
}

async function loadSettings() {
    const { data, error } = await mySupabase
        .from("settings")
        .select("payday_day, living_budget, savings_balance")
        .eq("user_id", requireCurrentUserId())
        .maybeSingle();

    if (error) throw error;

    if (data) {
        state.settings = data;
    } else {
        state.settings = { payday_day: 25, living_budget: 0, savings_balance: 0 };
    }
}

async function loadAccounts() {
    const { data, error } = await mySupabase
        .from("accounts")
        .select("id,name,balance,created_at,display_order")
        .eq("user_id", requireCurrentUserId())
        .order("display_order", { ascending: true })
        .order("id", { ascending: true });

    if (error) throw error;
    state.accounts = data || [];
}

async function loadCategories() {
    // 設定画面では非表示の種類も管理できるよう全件取得し、
    // 取引入力用の候補には有効な種類だけを使用する。
    const { data, error } = await mySupabase
        .from("categories")
        .select("id,type,name,is_active,transaction_type")
        .eq("user_id", requireCurrentUserId())
        .order("type")
        .order("name");

    if (error) throw error;
    state.allCategories = data || [];
    state.categories = state.allCategories.filter(c => c.is_active !== false);
}

async function loadTransactions() {
    const { data, error } = await mySupabase
        .from("transactions")
        .select(`
            id,user_id,account_id,transaction_date,transaction_type,
            category_id,name,amount,memo,created_at,updated_at,
            categories(type,name),
            accounts(name)
        `)
        .eq("user_id", requireCurrentUserId())
        .order("transaction_date", { ascending: false })
        .order("created_at", { ascending: false });

    if (error) throw error;
    state.transactions = data || [];
}

async function loadTransfers() {
    const { data, error } = await mySupabase
        .from("account_transfers")
        .select("id,user_id,from_account_id,to_account_id,transfer_date,amount,memo,created_at,updated_at")
        .eq("user_id", requireCurrentUserId())
        .order("transfer_date", { ascending: false })
        .order("created_at", { ascending: false });

    if (error) throw error;
    state.transfers = data || [];
}

async function loadSpecialExpenses() {
    const { data, error } = await mySupabase
        .from("special_expenses")
        .select("*")
        .eq("user_id", requireCurrentUserId())
        .order("planned_date", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false });

    if (error) throw error;
    state.specialExpenses = data || [];
}

function getCategoryName(t) {
    // 画面上の「種類」は categories.type（正式な種類名）を表示する。
    // categories.name は過去データの元名目が入る場合があるため、
    // 種類表示の第一候補には使用しない。
    return String(t.categories?.type || "").trim() || "未分類";
}

function getCategoryType(t) {
    return String(t.categories?.type || "").trim();
}

// ============================================================
// 日本の祝日・振替休日を考慮した「実際の給料日」計算
//
// 設定上の給料日（例：毎月25日）が土日祝日に当たった場合、
// その日より前の「平日（祝日を除く月〜金）」へ前倒しする。
// 祝日は外部APIに依存せず、このアプリ内で自動計算するため、
// GitHub Pagesだけでも将来の日付を継続して判定できる。
// ============================================================

function pad2(value) {
    return String(value).padStart(2, "0");
}

function makeDateKey(year, monthIndex, day) {
    return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function nthWeekdayOfMonth(year, monthIndex, weekday, nth) {
    // weekday: 0=日曜 ... 6=土曜
    const first = new Date(year, monthIndex, 1);
    const offset = (weekday - first.getDay() + 7) % 7;
    return 1 + offset + (nth - 1) * 7;
}

function lastDayOfMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
}

function vernalEquinoxDay(year) {
    // 日本の春分日は国立天文台の近似式に基づく計算。
    // 1980〜2099年の範囲で実用上正確に扱える。
    return Math.floor(
        20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)
    );
}

function autumnalEquinoxDay(year) {
    // 日本の秋分日の近似式。
    // 1980〜2099年の範囲で実用上正確に扱える。
    return Math.floor(
        23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4)
    );
}

function getJapaneseNationalHolidayBaseKeys(year) {
    const holidays = new Set();
    const add = (monthIndex, day) => holidays.add(makeDateKey(year, monthIndex, day));

    // 元日
    add(0, 1);

    // 成人の日：1月第2月曜日
    add(0, nthWeekdayOfMonth(year, 0, 1, 2));

    // 建国記念の日
    add(1, 11);

    // 天皇誕生日：2020年以降は2月23日
    if (year >= 2020) add(1, 23);

    // 春分の日・秋分の日
    if (year >= 1980 && year <= 2099) {
        add(2, vernalEquinoxDay(year));
    }

    // 昭和の日
    add(3, 29);

    // 憲法記念日・みどりの日・こどもの日
    add(4, 3);
    add(4, 4);
    add(4, 5);

    // 海の日：7月第3月曜日
    add(6, nthWeekdayOfMonth(year, 6, 1, 3));

    // 山の日：8月11日
    if (year >= 2016) add(7, 11);

    // 敬老の日：9月第3月曜日
    add(8, nthWeekdayOfMonth(year, 8, 1, 3));

    if (year >= 1980 && year <= 2099) {
        add(8, autumnalEquinoxDay(year));
    }

    // スポーツの日：10月第2月曜日
    add(9, nthWeekdayOfMonth(year, 9, 1, 2));

    // 文化の日・勤労感謝の日
    add(10, 3);
    add(10, 23);

    // 2020年は東京オリンピック特例で海の日・スポーツの日・山の日が移動。
    // 2021年も同様の特例。
    if (year === 2020) {
        holidays.delete(makeDateKey(year, 6, nthWeekdayOfMonth(year, 6, 1, 3)));
        holidays.delete(makeDateKey(year, 9, nthWeekdayOfMonth(year, 9, 1, 2)));
        holidays.delete(makeDateKey(year, 7, 11));
        add(6, 23); // 海の日
        add(6, 24); // スポーツの日
        add(7, 10); // 山の日
    }

    if (year === 2021) {
        holidays.delete(makeDateKey(year, 6, nthWeekdayOfMonth(year, 6, 1, 3)));
        holidays.delete(makeDateKey(year, 9, nthWeekdayOfMonth(year, 9, 1, 2)));
        holidays.delete(makeDateKey(year, 7, 11));
        add(6, 22); // 海の日
        add(6, 23); // スポーツの日
        add(7, 8);  // 山の日
    }

    return holidays;
}

function getJapaneseNationalHolidays(year) {
    const holidays = getJapaneseNationalHolidayBaseKeys(year);

    // 国民の休日：祝日に挟まれた平日を休日として扱う。
    // 例：敬老の日と秋分の日に挟まれる日など。
    const daysInYear = (new Date(year + 1, 0, 1) - new Date(year, 0, 1)) / 86400000;
    for (let i = 1; i < daysInYear - 1; i++) {
        const d = new Date(year, 0, 1 + i);
        if (d.getDay() === 0 || d.getDay() === 6) continue;
        const prev = new Date(d);
        prev.setDate(prev.getDate() - 1);
        const next = new Date(d);
        next.setDate(next.getDate() + 1);
        if (holidays.has(dateToLocalString(prev)) && holidays.has(dateToLocalString(next))) {
            holidays.add(dateToLocalString(d));
        }
    }

    // 振替休日：祝日が日曜日に当たった場合、次の休日でない平日へ振り替える。
    // 国民の休日も含めて順次埋める。
    const originalHolidayKeys = [...holidays];
    for (const key of originalHolidayKeys) {
        const d = new Date(`${key}T00:00:00`);
        if (d.getDay() !== 0) continue;

        const substitute = new Date(d);
        substitute.setDate(substitute.getDate() + 1);
        while (
            substitute.getDay() === 0 ||
            substitute.getDay() === 6 ||
            holidays.has(dateToLocalString(substitute))
        ) {
            substitute.setDate(substitute.getDate() + 1);
        }
        holidays.add(dateToLocalString(substitute));
    }

    return holidays;
}

function getActualPayday(year, monthIndex, paydayDay) {
    const requestedDay = Math.min(31, Math.max(1, Number(paydayDay || 25)));
    // 31日など、対象月に存在しない日が設定されても月をまたがないようにする。
    const day = Math.min(requestedDay, lastDayOfMonth(year, monthIndex));
    const target = new Date(year, monthIndex, day);
    const holidays = getJapaneseNationalHolidays(year);

    while (
        target.getDay() === 0 ||
        target.getDay() === 6 ||
        holidays.has(dateToLocalString(target))
    ) {
        target.setDate(target.getDate() - 1);
    }

    return target;
}

function getCycleRange() {
    const today = getExcelTodayDate();
    const payday = Math.min(31, Math.max(1, Number(state.settings.payday_day || 25)));
    const year = today.getFullYear();
    const month = today.getMonth();

    const thisMonthPayday = getActualPayday(year, month, payday);
    let start;

    if (today >= thisMonthPayday) {
        start = thisMonthPayday;
    } else {
        start = getActualPayday(year, month - 1, payday);
    }

    const nextPayday = getActualPayday(start.getFullYear(), start.getMonth() + 1, payday);
    const end = new Date(nextPayday);
    end.setDate(end.getDate() - 1);

    return { start, end, nextPayday };
}

function dateToLocalString(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function transactionDate(t) {
    return new Date(`${t.transaction_date}T00:00:00`);
}

function inRange(t, start, end) {
    const d = transactionDate(t);
    return d >= start && d <= end;
}

function getCycleTransactions() {
    const { start, end } = getCycleRange();
    return state.transactions.filter(t => inRange(t, start, end));
}

function getLivingExpenses(cycleTransactions) {
    return cycleTransactions.filter(t =>
        t.transaction_type === "expense" &&
        getCategoryType(t) === "生活費"
    );
}

function getSpecialTopUps() {
    const { start, end } = getCycleRange();
    return state.specialExpenses.reduce((sum, item) => {
        if (!item.planned_date) return sum;
        const d = new Date(`${item.planned_date}T00:00:00`);
        if (d < start || d > end) return sum;
        return sum + Math.max(0, Number(item.actual_amount || 0) - Number(item.planned_amount || 0));
    }, 0);
}

// Excelの「今月生活費」計算で、今後使う予定として確保されている
// 特別費の残額（予定額－実績額のうちプラスのもの）を合計する。
function getSpecialRemainingReserve() {
    const { start, end } = getCycleRange();
    return state.specialExpenses.reduce((sum, item) => {
        if (!item.planned_date) return sum;
        const d = new Date(`${item.planned_date}T00:00:00`);
        if (d < start || d > end) return sum;
        const remaining = Number(item.planned_amount || 0) - Number(item.actual_amount || 0);
        return sum + Math.max(0, remaining);
    }, 0);
}

function getExcelTodayDate() {
    // ExcelのTODAY()と同じ「今日の日付」だけを使う。
    // 時刻・タイムゾーンによるズレを計算に持ち込まない。
    return new Date(`${todayString()}T00:00:00`);
}

function diffDaysInclusive(start, end) {
    return Math.round((end - start) / 86400000) + 1;
}

function calculateHome() {
    const cycle = getCycleTransactions();
    const expenses = cycle.filter(t => t.transaction_type === "expense");
    const incomes = cycle.filter(t => t.transaction_type === "income");

    const { start, end, nextPayday } = getCycleRange();
    const excelToday = getExcelTodayDate();

    // ========================================================
    // Excelの計算式をそのまま再現する
    // ========================================================
    // K4 = 現在の「実際の」給料日（土日祝なら前営業日）
    // K6 = 次の「実際の」給料日
    //
    // G8 = 総残高
    // G6 = 貯金
    // G4（今月生活費）
    // = G8-G6-SUMIFS(
    //     特別費の残高,
    //     特別費の残高,">0",
    //     特別費の日付,">="&K4,
    //     特別費の日付,"<"&K6
    //   )
    //
    // H4（生活費進捗）
    // = SUMIFS(生活費支出,日付,">="&K4,日付,"<="&TODAY())
    //   /(G4+SUMIFS(同じ生活費支出))
    //
    // I4（今月生活費予測）
    // = SUMIFS(生活費支出,日付,">="&K4,日付,"<="&TODAY())
    //   /(TODAY()-K4+1)*(K6-K4)
    // ========================================================

    const totalBalance = state.accounts.reduce((sum, a) => sum + Number(a.balance || 0), 0);
    const savings = Number(state.settings.savings_balance || 0);
    const specialReserve = getSpecialRemainingReserve();

    // Excel G4「今月生活費」
    // Excel式に合わせ、Math.max(0, ...) では丸めない。
    const remaining = totalBalance - savings - specialReserve;

    // Excel H4 / I4 のSUMIFS相当。
    // 対象は「現在の給料日(K4)以上」かつ「TODAY()以下」の生活費支出のみ。
    const livingThroughToday = state.transactions.filter(t => {
        if (t.transaction_type !== "expense") return false;
        if (getCategoryType(t) !== "生活費") return false;
        const d = transactionDate(t);
        return d >= start && d <= excelToday;
    });

    const livingSpentThroughToday = livingThroughToday.reduce(
        (sum, t) => sum + Number(t.amount || 0),
        0
    );

    const totalCycleDays = Math.max(1, diffDaysInclusive(start, end));
    const elapsedDays = Math.max(1, diffDaysInclusive(start, excelToday));

    // Excel H4そのもの。
    const progress = (remaining + livingSpentThroughToday) !== 0
        ? livingSpentThroughToday / (remaining + livingSpentThroughToday)
        : 0;

    // Excel I4そのもの。
    const forecast = livingSpentThroughToday / elapsedDays * totalCycleDays;

    // 画面上の補助表示もExcel計算に合わせる。
    const averageDaily = livingSpentThroughToday / elapsedDays;
    const remainingDays = Math.max(1, totalCycleDays - elapsedDays + 1);
    const dailyGuideline = remaining / remainingDays;

    // getCycleRange() で求めた「次の実際の給料日」をそのまま使う。
    // 今月25日より前の日なら今月の前倒し日、25日以降なら翌月の前倒し日になる。
    // 今日が次回給料日の当日なら「0日」と表示する。
    const daysUntil = Math.max(0, Math.round((nextPayday - excelToday) / 86400000));

    return {
        cycle,
        expenses,
        incomes,
        living: livingThroughToday,
        totalBalance,
        livingSpent: livingSpentThroughToday,
        savings,
        specialReserve,
        specialTopUps: getSpecialTopUps(),
        impliedBudget: remaining + livingSpentThroughToday,
        remaining,
        averageDaily,
        dailyGuideline,
        forecast,
        progress,
        start,
        end,
        totalCycleDays,
        elapsedDays,
        daysUntil,
        nextPayday
    };
}
function renderAll() {
    renderHome();
    renderHistory();
    renderSpecialExpenses();
    renderAccountSettings();
    renderCategorySettings();
}

function renderHome() {
    const d = calculateHome();
    const startText = `${d.start.getMonth() + 1}/${d.start.getDate()}`;
    const endText = `${d.end.getMonth() + 1}/${d.end.getDate()}`;

    $("cycleLabel").textContent = `${startText}〜${endText}`;
    const paydayDay = Math.min(31, Math.max(1, Number(state.settings.payday_day || 25)));
    const nextActualPayday = d.nextPayday || getActualPayday(d.end.getFullYear(), d.end.getMonth() + 1, paydayDay);
    const nominalLabel = `毎月${paydayDay}日`;
    const actualLabel = `${nextActualPayday.getMonth() + 1}/${nextActualPayday.getDate()}`;
    const nominalDate = new Date(nextActualPayday.getFullYear(), nextActualPayday.getMonth(), Math.min(paydayDay, lastDayOfMonth(nextActualPayday.getFullYear(), nextActualPayday.getMonth())));
    const wasForwarded = nominalDate.getTime() !== nextActualPayday.getTime();
    $("paydayLabel").textContent = wasForwarded
        ? `給料日：${nominalLabel} → ${actualLabel}（前倒し）`
        : `給料日：${nominalLabel}（次回 ${actualLabel}）`;

    $("totalBalance").textContent = yen(d.totalBalance);

    // 設定画面で登録されているすべての口座をホーム画面に自動表示する。
    // 口座名を「銀行・財布・PayPay」に固定しないため、新しく追加した口座もそのまま反映される。
    const homeAccountList = $("homeAccountList");
    if (homeAccountList) {
        homeAccountList.innerHTML = state.accounts.length
            ? state.accounts.map(account => `
                <div>
                    <span>${escapeHtml(account.name || "名称未設定")}</span>
                    <strong>¥${yen(account.balance)}</strong>
                </div>
            `).join("")
            : `<div class="account-empty">口座が登録されていません</div>`;
    }

    $("cycleExpense").textContent = yen(d.expenses.reduce((s,t)=>s+Number(t.amount),0));
    $("cycleIncome").textContent = yen(d.incomes.reduce((s,t)=>s+Number(t.amount),0));
    $("livingExpense").textContent = yen(d.livingSpent);
    $("daysUntilPayday").textContent = d.daysUntil;

    $("livingRemaining").textContent = yen(d.remaining);
    $("livingSpent").textContent = yen(d.livingSpent);
    $("livingBudget").textContent = yen(d.impliedBudget);
    $("dailyGuideline").textContent = yen(Math.round(d.dailyGuideline));
    $("averageDaily").textContent = yen(Math.round(d.averageDaily));
    $("livingForecast").textContent = yen(Math.round(d.forecast));
    // H4の比率をそのまま表示。ただしCSSの幅としては0〜100%に収める。
    const progressWidth = Math.max(0, Math.min(100, d.progress * 100));
    $("livingProgressBar").style.width = `${progressWidth}%`;
    const progressLabel = $("livingProgressLabel");
    if (progressLabel) {
        progressLabel.textContent = `${(d.progress * 100).toFixed(2)}%`;
    }

    $("budgetStatus").textContent = "自動計算";
    $("budgetNote").textContent = d.specialReserve > 0
        ? `Excelと同じ計算式で、特別費残額 ¥${yen(d.specialReserve)} と貯金 ¥${yen(d.savings)} を除いて計算しています。`
        : `Excelと同じ計算式で、貯金 ¥${yen(d.savings)} を除いて現在残高から計算しています。`;

    const recent = state.transactions
        .filter(t => t.transaction_type === "expense")
        .slice(0, 5);

    $("recentList").innerHTML = recent.length
        ? recent.map(renderTransactionCompact).join("")
        : `<p class="empty-message">まだ支出がありません</p>`;
}

function renderTransactionCompact(t) {
    return `
        <div class="recent-item">
            <div class="item-main">
                <div class="item-name">${escapeHtml(t.name)}</div>
                <div class="item-sub">${escapeHtml(getCategoryName(t))} ・ ${escapeHtml(t.transaction_date)}</div>
            </div>
            <div class="item-amount expense-text">-¥${yen(t.amount)}</div>
        </div>`;
}

function renderHistory() {
    const search = $("historySearch").value.trim().toLowerCase();
    const type = $("historyTypeFilter").value;

    const transactionItems = state.transactions
        .filter(t => type === "all" || type === "transfer" || t.transaction_type === type)
        .filter(t => type !== "transfer")
        .filter(t => !search || `${t.name} ${t.memo || ""} ${getCategoryName(t)}`.toLowerCase().includes(search))
        .map(t => ({ kind: "transaction", date: t.transaction_date, created: t.created_at || "", html: renderHistoryItem(t) }));

    const transferItems = (type === "all" || type === "transfer" ? state.transfers : [])
        .filter(t => {
            const from = state.accounts.find(a => String(a.id) === String(t.from_account_id));
            const to = state.accounts.find(a => String(a.id) === String(t.to_account_id));
            const text = `${from?.name || ""} ${to?.name || ""} ${t.memo || ""} チャージ`;
            return !search || text.toLowerCase().includes(search);
        })
        .map(t => ({ kind: "transfer", date: t.transfer_date, created: t.created_at || "", html: renderTransferHistoryItem(t) }));

    const list = [...transactionItems, ...transferItems]
        .sort((a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created));

    $("historyList").innerHTML = list.length
        ? list.map(item => item.html).join("")
        : `<p class="empty-message">該当するデータがありません</p>`;
}

function renderTransferHistoryItem(t) {
    const from = state.accounts.find(a => String(a.id) === String(t.from_account_id));
    const to = state.accounts.find(a => String(a.id) === String(t.to_account_id));
    return `
        <div class="history-item">
            <div class="item-main">
                <div class="item-name">${escapeHtml(from?.name || "不明な口座")} → ${escapeHtml(to?.name || "不明な口座")}</div>
                <div class="item-sub">チャージ ・ ${escapeHtml(t.transfer_date)}</div>
                ${t.memo ? `<div class="item-sub">${escapeHtml(t.memo)}</div>` : ""}
                <div class="item-actions">
                    <button class="tiny-button" data-edit-transfer="${t.id}">編集</button>
                    <button class="tiny-button" data-delete-transfer="${t.id}">削除</button>
                </div>
            </div>
            <div class="item-amount">¥${yen(t.amount)}</div>
        </div>`;
}

function renderHistoryItem(t) {
    const typeLabel = t.transaction_type === "income" ? "収入" :
        t.transaction_type === "opening_balance" ? "初期残高" : "支出";
    const sign = t.transaction_type === "income" ? "+" : t.transaction_type === "opening_balance" ? "" : "-";
    const cls = t.transaction_type === "income" ? "income-text" :
        t.transaction_type === "opening_balance" ? "opening-text" : "expense-text";

    return `
        <div class="history-item">
            <div class="item-main">
                <div class="item-name">${escapeHtml(t.name)}</div>
                <div class="item-sub">${escapeHtml(typeLabel)} ・ ${escapeHtml(getCategoryName(t))} ・ ${escapeHtml(t.transaction_date)}${t.accounts?.name ? " ・ " + escapeHtml(t.accounts.name) : ""}</div>
                ${t.memo ? `<div class="item-sub">${escapeHtml(t.memo)}</div>` : ""}
                <div class="item-actions">
                    ${t.transaction_type !== "opening_balance" ? `<button class="tiny-button" data-edit-transaction="${t.id}">編集</button>` : ""}
                    ${t.transaction_type !== "opening_balance" ? `<button class="tiny-button" data-delete-transaction="${t.id}">削除</button>` : ""}
                </div>
            </div>
            <div class="item-amount ${cls}">${sign}¥${yen(t.amount)}</div>
        </div>`;
}

function getCategoriesForTransactionType(transactionType) {
    const hiddenLegacyCategoryNames = new Set([
        "趣味代",
        "遊戯代",
        "遊技代",
        "趣味代シュミダイ",
        "遊技代ユウギダイ"
    ]);

    // categories テーブルには、過去の表記を統合した際に
    // 「同じ種類(type)だが、元の name が異なる」複数行が残っています。
    // 履歴の category_id はそのまま保持する必要があるためDB上の行は削除せず、
    // 新規入力画面では type ごとに代表1件だけを表示します。
    const uniqueByType = new Map();

    for (const c of state.categories) {
        if (
            c.is_active === false ||
            hiddenLegacyCategoryNames.has(String(c.type || "").trim()) ||
            (c.transaction_type || "expense") !== transactionType
        ) {
            continue;
        }

        const typeLabel = String(c.type || "").trim();
        if (!typeLabel) continue;

        // 同じ type が複数行あっても、入力用プルダウンには1回だけ表示する。
        if (!uniqueByType.has(typeLabel)) {
            uniqueByType.set(typeLabel, c);
        }
    }

    return [...uniqueByType.values()].sort((a, b) =>
        String(a.type || "").localeCompare(String(b.type || ""), "ja")
    );
}

function findCategoryRepresentative(typeLabel, transactionType = "expense") {
    return state.categories.find(c =>
        (c.transaction_type || "expense") === transactionType &&
        String(c.type || "").trim() === String(typeLabel || "").trim()
    ) || null;
}

function populateTransactionForm() {
    const currentType = state.transactionType;
    const categories = getCategoriesForTransactionType(currentType);

    // iPhone / iOS Safari のネイティブ選択UIでは、CSSのダークモード継承により
    // option の文字色だけが暗くなって「文字が消えたように見える」ことがある。
    // innerHTMLではなく Option オブジェクトを使い、表示文字列を明示的に設定する。
    const categorySelect = $("transactionCategory");
    categorySelect.innerHTML = "";
    categorySelect.style.color = "#333";
    categorySelect.style.webkitTextFillColor = "#333";
    categorySelect.style.colorScheme = "light";

    const placeholder = new Option("選択してください", "", true, false);
    categorySelect.appendChild(placeholder);

    if (categories.length) {
        categories.forEach(c => {
            const label = String(c.type || "").trim();
            const option = new Option(label || "（名称未設定）", String(c.id));
            option.style.color = "#333";
            option.style.backgroundColor = "#fff";
            categorySelect.appendChild(option);
        });
    } else {
        categorySelect.innerHTML = "";
        categorySelect.appendChild(new Option("種類が登録されていません", ""));
    }

    const accountSelect = $("transactionAccount");
    accountSelect.innerHTML = "";
    accountSelect.style.color = "#333";
    accountSelect.style.webkitTextFillColor = "#333";
    accountSelect.style.colorScheme = "light";
    accountSelect.appendChild(new Option("口座を選択（任意）", "", true, false));
    state.accounts.forEach(a => {
        const option = new Option(String(a.name || ""), String(a.id));
        option.style.color = "#333";
        option.style.backgroundColor = "#fff";
        accountSelect.appendChild(option);
    });

    if (!$("transactionDate").value) $("transactionDate").value = todayString();

    ["transferFromAccount", "transferToAccount"].forEach(id => {
        const select = $(id);
        if (!select) return;
        const previous = select.value;
        select.innerHTML = "";
        select.appendChild(new Option("口座を選択", ""));
        state.accounts.forEach(a => select.appendChild(new Option(String(a.name || ""), String(a.id))));
        if (state.accounts.some(a => String(a.id) === String(previous))) select.value = previous;
    });
    if ($("transferDate") && !$("transferDate").value) $("transferDate").value = todayString();
}

function setTransactionType(type) {
    state.transactionType = type;
    document.querySelectorAll(".type-tab").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.type === type);
    });
    const isTransfer = type === "transfer";
    $("transactionFormPanel").classList.toggle("hidden", isTransfer);
    $("transferFormPanel").classList.toggle("hidden", !isTransfer);
    $("formTitle").textContent = isTransfer ? "チャージ" : "追加";
    populateTransactionForm();
}

function resetTransactionForm() {
    state.editingTransactionId = null;
    state.editingTransferId = null;
    $("transferDate").value = todayString();
    $("transferAmount").value = "";
    $("transferFromAccount").value = "";
    $("transferToAccount").value = "";
    $("transferMemo").value = "";
    $("saveTransferButton").textContent = "チャージを登録する";
    $("cancelTransferEditButton").classList.add("hidden");
    $("formTitle").textContent = "追加";
    $("transactionDate").value = todayString();
    $("transactionAmount").value = "";
    $("transactionName").value = "";
    $("transactionMemo").value = "";
    $("transactionAccount").value = "";
    setTransactionType("expense");
    $("saveTransactionButton").textContent = "登録する";
    $("cancelEditButton").classList.add("hidden");
}

// 指定した日付が属する給料日サイクルを取得する。
function getCycleRangeForDate(dateString) {
    const targetDate = new Date(`${dateString}T00:00:00`);
    const payday = Math.min(31, Math.max(1, Number(state.settings.payday_day || 25)));
    const year = targetDate.getFullYear();
    const month = targetDate.getMonth();
    const thisMonthPayday = getActualPayday(year, month, payday);

    const start = targetDate >= thisMonthPayday
        ? thisMonthPayday
        : getActualPayday(year, month - 1, payday);

    const nextPayday = getActualPayday(
        start.getFullYear(),
        start.getMonth() + 1,
        payday
    );
    const end = new Date(nextPayday);
    end.setDate(end.getDate() - 1);

    return { start, end };
}

async function addExpenseToMatchingSpecialExpense(date, categoryType, amount) {
    const normalizedType = String(categoryType || "").trim();
    if (!normalizedType) return;

    const { start, end } = getCycleRangeForDate(date);
    const matches = state.specialExpenses.filter(item => {
        if (String(item.name || "").trim() !== normalizedType) return false;
        if (!item.planned_date) return false;
        const plannedDate = new Date(`${item.planned_date}T00:00:00`);
        return plannedDate >= start && plannedDate <= end;
    });

    // 同じ期間・同じ名称の特別費が複数あると振り分け先を特定できないため、
    // 誤って複数件へ加算しない。
    if (matches.length !== 1) {
        if (matches.length > 1) {
            console.warn("同じ期間・名称の特別費が複数あるため、実績への自動加算をスキップしました。", {
                date, categoryType: normalizedType, matches
            });
        }
        return;
    }

    const special = matches[0];
    const nextActualAmount = Number(special.actual_amount || 0) + amount;
    const { error } = await mySupabase
        .from("special_expenses")
        .update({ actual_amount: nextActualAmount })
        .eq("id", special.id)
        .eq("user_id", requireCurrentUserId());

    if (error) throw error;
}

async function saveTransaction() {
    const date = $("transactionDate").value;
    const amount = Number($("transactionAmount").value);
    const categoryId = $("transactionCategory").value || null;
    const name = $("transactionName").value.trim();
    const accountId = $("transactionAccount").value || null;
    const memo = $("transactionMemo").value.trim();

    if (!date || !amount || amount <= 0 || !name) {
        alert("日付・金額・名目を入力してください。");
        return;
    }

    if (!categoryId) {
        alert("種類を選択してください。");
        return;
    }

    const button = $("saveTransactionButton");
    button.disabled = true;

    let transactionSaved = false;

    try {
        const payload = {
            transaction_date: date,
            transaction_type: state.transactionType,
            category_id: categoryId,
            name,
            amount,
            memo: memo || null,
            account_id: accountId
        };

        if (state.editingTransactionId) {
            const { error } = await mySupabase
                .from("transactions")
                .update(payload)
                .eq("id", state.editingTransactionId)
                .eq("user_id", requireCurrentUserId());

            if (error) throw error;
            transactionSaved = true;
        } else {
            const { error } = await mySupabase
                .from("transactions")
                .insert({
                    ...payload,
                    user_id: requireCurrentUserId()
                });

            if (error) throw error;
            transactionSaved = true;

            // 新規の「支出」登録時のみ、選択した種類と同じ名称の特別費へ実績を加算。
            // 編集時は二重加算を防ぐため自動加算しない。
            if (state.transactionType === "expense") {
                const selectedCategory = state.categories.find(c =>
                    String(c.id) === String(categoryId)
                );
                const categoryType = String(selectedCategory?.type || "").trim();

                try {
                    await addExpenseToMatchingSpecialExpense(date, categoryType, amount);
                } catch (specialError) {
                    console.error("特別費実績の自動加算に失敗しました:", specialError);
                    alert(
                        "支出は登録されましたが、特別費の実績を自動更新できませんでした。\n" +
                        (specialError.message || "原因不明のエラー") +
                        "\n特別費画面で実績を確認してください。"
                    );
                }
            }
        }

        // 保存後の画面データを最新状態へ同期する。
        try {
            await Promise.all([
                loadTransactions(),
                loadAccounts(),
                loadSpecialExpenses()
            ]);
        } catch (refreshError) {
            console.error("保存後の画面データ更新エラー:", refreshError);
        }

        resetTransactionForm();
        renderAll();
        showView("historyView");

    } catch (error) {
        console.error("取引保存エラー:", error);
        if (!transactionSaved) {
            alert("取引を保存できませんでした。\n" + (error.message || "原因不明のエラー"));
        } else {
            alert("取引は登録されましたが、画面の更新に失敗しました。画面を再読み込みしてください。");
        }
    } finally {
        button.disabled = false;
    }
}

async function deleteTransaction(id) {
    if (!confirm("この取引を削除しますか？")) return;

    try {
        // -----------------------------------------------------
        // DBから削除。
        // accounts.balance はSTEP8のDELETEトリガーが
        // 自動的に元へ戻す。
        // -----------------------------------------------------
        const { error } = await mySupabase
            .from("transactions")
            .delete()
            .eq("id", id)
            .eq("user_id", requireCurrentUserId());

        if (error) throw error;

        // -----------------------------------------------------
        // 削除成功後、履歴と口座残高を同時に最新化。
        // 以前はloadAccounts()を呼んでいなかったため、
        // 財布残高が画面上だけ古いままになる問題があった。
        // -----------------------------------------------------
        try {
            await Promise.all([
                loadTransactions(),
                loadAccounts()
            ]);
        } catch (refreshError) {
            console.error("削除後の画面データ更新エラー:", refreshError);
            // 削除自体は成功しているので、
            // 削除失敗のメッセージは表示しない。
        }

        renderAll();

    } catch (error) {
        console.error("取引削除エラー:", error);
        alert("削除できませんでした。\n" + (error.message || "原因不明のエラー"));
    }
}

function startEditTransaction(id) {
    const t = state.transactions.find(x => x.id === id);
    if (!t || t.transaction_type === "opening_balance") return;

    state.editingTransactionId = id;
    state.transactionType = t.transaction_type;
    $("formTitle").textContent = "取引を編集";
    $("transactionDate").value = t.transaction_date;
    $("transactionAmount").value = t.amount;
    $("transactionName").value = t.name;
    $("transactionMemo").value = t.memo || "";
    populateTransactionForm();
    const categoryType = getCategoryType(t);
    const representative = findCategoryRepresentative(categoryType, t.transaction_type);
    $("transactionCategory").value = representative?.id || "";
    $("transactionAccount").value = t.account_id || "";
    $("saveTransactionButton").textContent = "変更を保存";
    $("cancelEditButton").classList.remove("hidden");
    document.querySelectorAll(".type-tab").forEach(btn => btn.classList.toggle("active", btn.dataset.type === t.transaction_type));
    showView("addView");
}

async function saveTransfer() {
    const date = $("transferDate").value;
    const amount = Number($("transferAmount").value);
    const fromId = $("transferFromAccount").value;
    const toId = $("transferToAccount").value;
    const memo = $("transferMemo").value.trim();

    if (!date || !Number.isSafeInteger(amount) || amount <= 0 || !fromId || !toId) {
        alert("日付・金額・チャージ元・チャージ先を正しく入力してください。");
        return;
    }
    if (String(fromId) === String(toId)) {
        alert("チャージ元とチャージ先には異なる口座を選択してください。");
        return;
    }
    const from = state.accounts.find(a => String(a.id) === String(fromId));
    const to = state.accounts.find(a => String(a.id) === String(toId));
    if (!from || !to) {
        alert("選択した口座が見つかりません。口座一覧を更新してください。");
        return;
    }
    const availableBalance = Number(from.balance || 0) +
        (state.editingTransferId && String(state.transfers.find(t => String(t.id) === String(state.editingTransferId))?.from_account_id) === String(fromId)
            ? Number(state.transfers.find(t => String(t.id) === String(state.editingTransferId))?.amount || 0)
            : 0);
    if (availableBalance < amount) {
        alert(`チャージ元「${from.name}」の残高が不足しています。\n現在の残高：¥${yen(availableBalance)}`);
        return;
    }

    const button = $("saveTransferButton");
    button.disabled = true;
    try {
        const payload = {
            user_id: requireCurrentUserId(),
            from_account_id: fromId,
            to_account_id: toId,
            transfer_date: date,
            amount,
            memo: memo || null,
            updated_at: new Date().toISOString()
        };
        let result;
        if (state.editingTransferId) {
            result = await mySupabase.from("account_transfers")
                .update(payload)
                .eq("id", state.editingTransferId)
                .eq("user_id", requireCurrentUserId());
        } else {
            result = await mySupabase.from("account_transfers").insert(payload);
        }
        if (result.error) throw result.error;

        await Promise.all([loadTransfers(), loadAccounts()]);
        resetTransactionForm();
        renderAll();
        showView("historyView");
    } catch (error) {
        console.error("チャージ保存エラー:", error);
        alert("チャージを保存できませんでした。\n" + (error.message || "原因不明のエラー"));
    } finally {
        button.disabled = false;
    }
}

function startEditTransfer(id) {
    const transfer = state.transfers.find(t => String(t.id) === String(id));
    if (!transfer) return;
    state.editingTransferId = transfer.id;
    setTransactionType("transfer");
    $("transferDate").value = transfer.transfer_date;
    $("transferAmount").value = transfer.amount;
    $("transferFromAccount").value = String(transfer.from_account_id);
    $("transferToAccount").value = String(transfer.to_account_id);
    $("transferMemo").value = transfer.memo || "";
    $("saveTransferButton").textContent = "チャージを更新する";
    $("cancelTransferEditButton").classList.remove("hidden");
    showView("addView");
}

async function deleteTransfer(id) {
    if (!confirm("このチャージ履歴を削除しますか？\n口座残高も自動的に元へ戻ります。")) return;
    try {
        const { error } = await mySupabase.from("account_transfers")
            .delete().eq("id", id).eq("user_id", requireCurrentUserId());
        if (error) throw error;
        await Promise.all([loadTransfers(), loadAccounts()]);
        renderAll();
    } catch (error) {
        console.error("チャージ削除エラー:", error);
        alert("チャージを削除できませんでした。\n" + (error.message || "原因不明のエラー"));
    }
}

function renderSpecialExpenses() {
    const list = $("specialList");
    const filter = $("specialDisplayMode");
    const mode = filter?.value || state.specialDisplayMode || "cycle";
    state.specialDisplayMode = mode;

    if (!state.specialExpenses.length) {
        list.innerHTML = `<p class="empty-message">特別費はまだありません</p>`;
        return;
    }

    const { start, end } = getCycleRange();
    const filteredSpecialExpenses = state.specialExpenses.filter(item => {
        if (mode === "all") return true;
        if (!item.planned_date) return false;
        const d = new Date(`${item.planned_date}T00:00:00`);
        return d >= start && d <= end;
    });

    const sortedSpecialExpenses = [...filteredSpecialExpenses].sort((a, b) => {
        // 予定日が新しい順。予定日なしは最後。
        if (!a.planned_date && !b.planned_date) {
            return String(b.created_at || "").localeCompare(String(a.created_at || ""));
        }
        if (!a.planned_date) return 1;
        if (!b.planned_date) return -1;
        const dateCompare = String(b.planned_date).localeCompare(String(a.planned_date));
        if (dateCompare !== 0) return dateCompare;
        return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });

    if (!sortedSpecialExpenses.length) {
        const startText = `${start.getMonth() + 1}/${start.getDate()}`;
        const endText = `${end.getMonth() + 1}/${end.getDate()}`;
        list.innerHTML = `<p class="empty-message">${escapeHtml(startText)}〜${escapeHtml(endText)}の特別費はありません</p>`;
        return;
    }

    list.innerHTML = sortedSpecialExpenses.map(item => {
        const planned = Number(item.planned_amount || 0);
        const actual = Number(item.actual_amount || 0);
        const remaining = planned - actual;
        const topUp = Math.max(0, -remaining);

        return `
            <div class="special-item">
                <div class="special-top">
                    <div>
                        <div class="special-name">${escapeHtml(item.name)}</div>
                        <div class="special-date">${item.planned_date ? escapeHtml(item.planned_date) : "予定日なし"}</div>
                    </div>
                    ${topUp > 0 ? `<span class="badge over">¥${yen(topUp)}補填</span>` : ""}
                </div>
                <div class="special-values">
                    <div><span>予定</span><strong>¥${yen(planned)}</strong></div>
                    <div><span>実績</span><strong>¥${yen(actual)}</strong></div>
                    <div><span>${remaining >= 0 ? "残り" : "超過"}</span><strong class="${remaining < 0 ? "over" : ""}">¥${yen(Math.abs(remaining))}</strong></div>
                </div>
                ${item.memo ? `<div class="item-sub">${escapeHtml(item.memo)}</div>` : ""}
                <div class="special-actions">
                    <button class="tiny-button" data-edit-special="${item.id}">編集</button>
                    <button class="tiny-button" data-copy-special="${item.id}">コピー</button>
                    <button class="tiny-button" data-delete-special="${item.id}">削除</button>
                </div>
            </div>`;
    }).join("");
}

function openSpecialModal(id = null) {
    state.editingSpecialId = id;
    const item = id ? state.specialExpenses.find(x => x.id === id) : null;
    const isEditing = Boolean(item);

    $("specialModalTitle").textContent = isEditing ? "特別費を編集" : "特別費を追加";
    $("specialDate").value = item?.planned_date || todayString();
    $("specialName").value = item?.name || "";
    $("specialPlanned").value = item?.planned_amount ?? "";
    $("specialActual").value = item?.actual_amount ?? 0;
    $("specialAddAmount").value = "";

    // 既存の特別費を編集するときだけ「今回使った金額を追加」を表示する。
    // ここに入力した金額は、現在の実績に自動加算して保存する。
    $("specialAddAmountGroup").classList.toggle("hidden", !isEditing);

    $("specialMemo").value = item?.memo || "";
    $("specialModal").classList.remove("hidden");
}

// 特別費をコピーして新規追加する。元データは変更せず、コピー先は新しいIDでINSERTする。
function copySpecialExpense(id) {
    const item = state.specialExpenses.find(x => x.id === id);
    if (!item) {
        alert("コピーする特別費が見つかりませんでした。");
        return;
    }

    state.editingSpecialId = null;
    $("specialModalTitle").textContent = "特別費をコピーして追加";
    $("specialDate").value = item.planned_date || todayString();
    $("specialName").value = item.name || "";
    $("specialPlanned").value = item.planned_amount ?? "";
    $("specialActual").value = item.actual_amount ?? 0;
    $("specialAddAmount").value = "";
    $("specialAddAmountGroup").classList.add("hidden");
    $("specialMemo").value = item.memo || "";
    $("specialModal").classList.remove("hidden");
}

function closeSpecialModal() {
    state.editingSpecialId = null;
    $("specialAddAmount").value = "";
    $("specialAddAmountGroup").classList.add("hidden");
    $("specialModal").classList.add("hidden");
}

async function saveSpecialExpense() {
    const plannedDate = $("specialDate").value || null;
    const name = $("specialName").value.trim();
    const plannedAmount = Number($("specialPlanned").value);
    const currentActualAmount = Number($("specialActual").value || 0);
    const addAmount = Number($("specialAddAmount").value || 0);
    const memo = $("specialMemo").value.trim();

    // 編集時は「今回使った金額」を既存の実績に自動加算する。
    // 新規追加・コピー時は追加欄が非表示なので、実績欄の値をそのまま保存する。
    const actualAmount = currentActualAmount + (
        state.editingSpecialId ? addAmount : 0
    );

    if (
        !name ||
        !Number.isFinite(plannedAmount) ||
        !Number.isFinite(currentActualAmount) ||
        !Number.isFinite(addAmount) ||
        plannedAmount < 0 ||
        currentActualAmount < 0 ||
        addAmount < 0
    ) {
        alert("名目・金額を正しく入力してください。");
        return;
    }

    const payload = {
        planned_date: plannedDate,
        name,
        planned_amount: plannedAmount,
        actual_amount: actualAmount,
        memo: memo || null
    };

    const button = $("saveSpecialButton");
    button.disabled = true;

    try {
        let error;
        if (state.editingSpecialId) {
            ({ error } = await mySupabase
                .from("special_expenses")
                .update(payload)
                .eq("id", state.editingSpecialId)
                .eq("user_id", requireCurrentUserId()));
        } else {
            ({ error } = await mySupabase
                .from("special_expenses")
                .insert({ ...payload, user_id: requireCurrentUserId() }));
        }

        if (error) throw error;

        await loadSpecialExpenses();
        closeSpecialModal();
        renderAll();
    } catch (error) {
        console.error(error);
        alert("特別費を保存できませんでした。\n" + error.message);
    } finally {
        button.disabled = false;
    }
}

async function deleteSpecialExpense(id) {
    if (!confirm("この特別費を削除しますか？")) return;

    try {
        const { error } = await mySupabase
            .from("special_expenses")
            .delete()
            .eq("id", id)
            .eq("user_id", requireCurrentUserId());

        if (error) throw error;

        await loadSpecialExpenses();
        renderAll();
    } catch (error) {
        console.error(error);
        alert("削除できませんでした。\n" + error.message);
    }
}

function renderAccountSettings() {
    const list = $("accountSettingsList");
    if (!list) return;

    list.innerHTML = state.accounts.length
        ? state.accounts.map((a, index) => `
            <div class="settings-row">
                <div class="settings-row-main">
                    <strong>${escapeHtml(a.name)}</strong>
                    <span>現在残高：¥${yen(a.balance)}</span>
                </div>

                <div class="settings-row-actions">

                    <button
                        class="small-button"
                        data-move-account-up="${a.id}"
                        ${index === 0 ? "disabled" : ""}
                    >
                        ⬆️
                    </button>

                    <button
                        class="small-button"
                        data-move-account-down="${a.id}"
                        ${index === state.accounts.length - 1 ? "disabled" : ""}
                    >
                        ⬇️
                    </button>

                    <button
                        class="small-button"
                        data-edit-account="${a.id}"
                    >
                        編集
                    </button>

                    <button
                        class="small-button danger-button"
                        data-delete-account="${a.id}"
                    >
                        削除
                    </button>

                </div>
            </div>
        `).join("")
        : `<p class="empty-message">口座がありません</p>`;
}

async function moveAccount(accountId, direction) {
    const currentIndex = state.accounts.findIndex(
        account => account.id === accountId
    );

    if (currentIndex === -1) return;

    const targetIndex =
        direction === "up"
            ? currentIndex - 1
            : currentIndex + 1;

    if (
        targetIndex < 0 ||
        targetIndex >= state.accounts.length
    ) {
        return;
    }

    // 入れ替える2つの口座
    const currentAccount = state.accounts[currentIndex];
    const targetAccount = state.accounts[targetIndex];

    try {
        // display_orderは通常1以上なので、
        // 一時的に-1を使う
        const temporaryOrder = -1;

        // ① 移動する口座を一時的な番号に変更
        let { error } = await mySupabase
            .from("accounts")
            .update({
                display_order: temporaryOrder
            })
            .eq("id", currentAccount.id)
            .eq("user_id", requireCurrentUserId());

        if (error) throw error;

        // ② 相手の口座を移動元の順番へ
        ({ error } = await mySupabase
            .from("accounts")
            .update({
                display_order: currentAccount.display_order
            })
            .eq("id", targetAccount.id)
            .eq("user_id", requireCurrentUserId()));

        if (error) throw error;

        // ③ 移動元の口座を相手の順番へ
        ({ error } = await mySupabase
            .from("accounts")
            .update({
                display_order: targetAccount.display_order
            })
            .eq("id", currentAccount.id)
            .eq("user_id", requireCurrentUserId()));

        if (error) throw error;

        // 最新の順番を取得
        await loadAccounts();

        // 全画面を更新
        renderAll();

    } catch (error) {
        console.error("口座並び替えエラー:", error);

        alert(
            "口座の順番を変更できませんでした。\n" +
            (error.message || "原因不明のエラー")
        );
    }
}

function getUniqueCategoryTypes() {
    const map = new Map();
    for (const c of (state.allCategories || state.categories)) {
        const typeLabel = String(c.type || "").trim();
        if (!typeLabel) continue;
        if (!map.has(typeLabel)) {
            map.set(typeLabel, {
                type: typeLabel,
                transaction_type: c.transaction_type || "expense",
                categoryIds: [],
                is_active: false
            });
        }
        const item = map.get(typeLabel);
        item.categoryIds.push(c.id);
        if (c.is_active !== false) item.is_active = true;
        // If any category in this type is used for income only, preserve that
        // information; otherwise default to expense.
        if (c.transaction_type === "income") item.transaction_type = "income";
    }
    return [...map.values()].sort((a,b) => a.type.localeCompare(b.type, "ja"));
}

function renderCategorySettings() {
    const list = $("categorySettingsList");
    if (!list) return;

    const types = getUniqueCategoryTypes();
    list.innerHTML = types.length
        ? types.map(c => `
            <div class="settings-row">
                <div class="settings-row-main">
                    <strong>${escapeHtml(c.type)}</strong>
                    <span>${c.transaction_type === "income" ? "収入" : "支出"}・${c.is_active ? "表示中" : "非表示"}</span>
                </div>
                <div class="settings-row-actions">
                    <button class="small-button" data-toggle-category-type="${escapeHtml(c.type)}" data-next-active="${c.is_active ? "false" : "true"}">${c.is_active ? "非表示にする" : "表示する"}</button>
                    <button class="small-button" data-edit-category-type="${escapeHtml(c.type)}">編集</button>
                    <button class="small-button danger-button" data-delete-category-type="${escapeHtml(c.type)}">削除</button>
                </div>
            </div>
        `).join("")
        : `<p class="empty-message">種類がありません</p>`;
}

function populateSettings() {
    $("paydaySetting").value = state.settings.payday_day ?? 25;
    $("livingBudgetSetting").value = state.settings.living_budget ?? 0;
    $("savingsBalanceSetting").value = state.settings.savings_balance ?? 0;
    renderAccountSettings();
    renderCategorySettings();
}

async function saveSettings() {
    const payday = Number($("paydaySetting").value);
    const budget = Number($("livingBudgetSetting").value);
    const savings = Number($("savingsBalanceSetting").value);

    if (!Number.isInteger(payday) || payday < 1 || payday > 31 ||
        !Number.isFinite(budget) || budget < 0 ||
        !Number.isFinite(savings) || savings < 0) {
        alert("給料日・生活費予算・貯金額を正しく入力してください。");
        return;
    }

    try {
        const { data, error } = await mySupabase
            .from("settings")
            .upsert({
                user_id: requireCurrentUserId(),
                payday_day: payday,
                living_budget: budget,
                savings_balance: savings
            }, { onConflict: "user_id" })
            .select("payday_day,living_budget,savings_balance")
            .single();

        if (error) throw error;

        state.settings = data;
        $("settingsMessage").textContent = "設定を保存しました。";
        renderAll();
    } catch (error) {
        console.error(error);
        alert("設定を保存できませんでした。\n" + error.message);
    }
}

function openAccountModal(accountId = null) {
    const account = accountId
        ? state.accounts.find(a => a.id === accountId)
        : null;

    $("accountModalTitle").textContent = account ? "口座を編集" : "口座を追加";
    $("accountId").value = account?.id || "";
    $("accountName").value = account?.name || "";
    $("accountBalance").value = account ? Number(account.balance) : 0;
    $("accountModal").classList.remove("hidden");
}

function closeAccountModal() {
    $("accountModal").classList.add("hidden");
}

async function saveAccount() {
    const id = $("accountId").value;
    const name = $("accountName").value.trim();
    const balance = Number($("accountBalance").value);

    if (!name || !Number.isFinite(balance) || balance < 0) {
        alert("口座名と残高を正しく入力してください。");
        return;
    }

    try {

        // ==============================
        // 編集
        // ==============================
        if (id) {

            const { error } = await mySupabase
                .from("accounts")
                .update({
                    name,
                    balance,
                    updated_at: new Date().toISOString()
                })
                .eq("id", id)
                .eq("user_id", requireCurrentUserId());

            if (error) throw error;

        }

        // ==============================
        // 新規追加
        // ==============================
        else {

            // 現在登録されている口座の中で
            // 一番大きいdisplay_orderを取得
            const maxDisplayOrder = state.accounts.reduce(
                (max, account) =>
                    Math.max(
                        max,
                        Number(account.display_order || 0)
                    ),
                0
            );

            // 必ず一番最後に追加
            const newDisplayOrder =
                maxDisplayOrder + 1;

            const { error } = await mySupabase
                .from("accounts")
                .insert({
                    user_id: requireCurrentUserId(),
                    name,
                    balance,
                    display_order: newDisplayOrder
                });

            if (error) throw error;
        }

        // 最新の順番を再取得
        await loadAccounts();

        closeAccountModal();

        renderAll();

    } catch (error) {

        console.error(error);

        alert(
            "口座を保存できませんでした。\n" +
            (error.message || "原因不明のエラー")
        );

    }
}

async function deleteAccount(id) {
    const account = state.accounts.find(a => a.id === id);
    if (!account) return;

    const { count, error: countError } = await mySupabase
        .from("transactions")
        .select("id", { count: "exact", head: true })
        .eq("account_id", id)
        .eq("user_id", requireCurrentUserId());

    if (countError) {
        console.error(countError);
        alert("口座の使用状況を確認できませんでした。\n" + countError.message);
        return;
    }

    if (count > 0) {
        alert("この口座には取引履歴が紐づいているため削除できません。\n先に取引の口座を変更してください。");
        return;
    }

    const { count: transferCount, error: transferCountError } = await mySupabase
        .from("account_transfers")
        .select("id", { count: "exact", head: true })
        .eq("user_id", requireCurrentUserId())
        .or(`from_account_id.eq.${id},to_account_id.eq.${id}`);
    if (transferCountError) {
        alert("チャージ履歴の使用状況を確認できませんでした。\n" + transferCountError.message);
        return;
    }
    if (transferCount > 0) {
        alert("この口座にはチャージ履歴が紐づいているため削除できません。\n先にチャージ履歴を削除してください。");
        return;
    }

    if (!confirm(`「${account.name}」を削除しますか？`)) return;

    try {
        const { error } = await mySupabase
            .from("accounts")
            .delete()
            .eq("id", id)
            .eq("user_id", requireCurrentUserId());

        if (error) throw error;

        await loadAccounts();
        renderAll();
    } catch (error) {
        console.error(error);
        alert("口座を削除できませんでした。\n" + error.message);
    }
}

function openCategoryModal(typeLabel = null) {
    const type = typeLabel ? String(typeLabel) : "";
    const item = type ? getUniqueCategoryTypes().find(x => x.type === type) : null;

    $("categoryModalTitle").textContent = item ? "種類を編集" : "種類を追加";
    $("categoryId").value = type;
    $("categoryName").value = item?.type || "";
    $("categoryGroup").value = item?.type || "";
    $("categoryTransactionType").value = item?.transaction_type || "expense";
    $("categoryModal").classList.remove("hidden");
}

function closeCategoryModal() {
    $("categoryModal").classList.add("hidden");
}

async function saveCategory() {
    const oldType = $("categoryId").value.trim();
    const newType = $("categoryName").value.trim();
    const transactionType = $("categoryTransactionType").value;

    if (!newType || !["expense", "income"].includes(transactionType)) {
        alert("種類名と支出／収入を正しく入力してください。");
        return;
    }

    try {
        if (oldType) {
            const { error } = await mySupabase
                .from("categories")
                .update({
                    type: newType,
                    transaction_type: transactionType,
                    is_active: true
                })
                .eq("user_id", requireCurrentUserId())
                .eq("type", oldType);

            if (error) throw error;
        } else {
            const { error } = await mySupabase
                .from("categories")
                .insert({
                    user_id: requireCurrentUserId(),
                    type: newType,
                    name: newType,
                    transaction_type: transactionType,
                    is_active: true
                });

            if (error) throw error;
        }

        await loadCategories();
        closeCategoryModal();
        renderAll();
        populateTransactionForm();
    } catch (error) {
        console.error("種類保存エラー:", error);
        if (error.code === "23505") {
            alert("同じ分類・種類名のカテゴリがすでに登録されています。別の種類名にしてください。");
        } else {
            alert("種類を保存できませんでした。\n" + (error.message || "原因不明のエラー"));
        }
    }
}

async function toggleCategoryType(typeLabel, nextActive) {
    const type = String(typeLabel || "").trim();
    if (!type) return;

    const action = nextActive ? "表示" : "非表示";
    if (!confirm(`「${type}」を${action}にしますか？\\n${nextActive ? "取引入力の種類候補に表示されます。" : "取引入力の種類候補から隠れます。過去の履歴は削除されません。"}`)) return;

    try {
        const { error } = await mySupabase
            .from("categories")
            .update({ is_active: nextActive })
            .eq("user_id", requireCurrentUserId())
            .eq("type", type);

        if (error) throw error;

        await loadCategories();
        populateTransactionForm();
        renderAll();
    } catch (error) {
        console.error("種類の表示切り替えエラー:", error);
        alert("種類の表示状態を変更できませんでした。\\n" + (error.message || "原因不明のエラー"));
    }
}

async function deleteCategoryType(typeLabel) {
    const type = String(typeLabel || "").trim();
    if (!type) return;

    const { data: rows, error: rowsError } = await mySupabase
        .from("categories")
        .select("id,type,name")
        .eq("user_id", requireCurrentUserId())
        .eq("type", type);

    if (rowsError) {
        console.error(rowsError);
        alert("種類の使用状況を確認できませんでした。\n" + rowsError.message);
        return;
    }

    const ids = (rows || []).map(r => r.id);
    if (!ids.length) return;

    const { count, error: countError } = await mySupabase
        .from("transactions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", requireCurrentUserId())
        .in("category_id", ids);

    if (countError) {
        console.error(countError);
        alert("種類の使用状況を確認できませんでした。\n" + countError.message);
        return;
    }

    if (count > 0) {
        alert("この種類には取引履歴が紐づいているため削除できません。\n履歴を残したまま安全に管理するためです。");
        return;
    }

    if (!confirm(`「${type}」を削除しますか？`)) return;

    try {
        const { error } = await mySupabase
            .from("categories")
            .update({ is_active: false })
            .eq("user_id", requireCurrentUserId())
            .eq("type", type);

        if (error) throw error;

        await loadCategories();
        renderAll();
        populateTransactionForm();
    } catch (error) {
        console.error("種類削除エラー:", error);
        alert("種類を削除できませんでした。\n" + (error.message || "原因不明のエラー"));
    }
}

function showView(viewId) {
    document.querySelectorAll(".view").forEach(view => view.classList.add("hidden"));
    $(viewId).classList.remove("hidden");

    document.querySelectorAll(".nav-button").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.view === viewId);
    });

    if (viewId === "historyView") renderHistory();
    if (viewId === "specialView") renderSpecialExpenses();
    if (viewId === "settingsView") populateSettings();
}

document.querySelectorAll(".nav-button").forEach(btn => {
    btn.addEventListener("click", () => {
        if (btn.dataset.view === "addView") resetTransactionForm();
        showView(btn.dataset.view);
    });
});

document.querySelectorAll(".type-tab").forEach(btn => {
    btn.addEventListener("click", () => setTransactionType(btn.dataset.type));
});

$("goHistoryButton").addEventListener("click", () => showView("historyView"));
$("loginButton").addEventListener("click", login);
$("logoutButton").addEventListener("click", logout);
$("saveTransactionButton").addEventListener("click", saveTransaction);
$("saveTransferButton").addEventListener("click", saveTransfer);
$("cancelTransferEditButton").addEventListener("click", resetTransactionForm);
$("cancelEditButton").addEventListener("click", resetTransactionForm);
$("historySearch").addEventListener("input", renderHistory);
$("historyTypeFilter").addEventListener("change", renderHistory);
$("saveSettingsButton").addEventListener("click", saveSettings);
$("newSpecialButton").addEventListener("click", () => openSpecialModal());
$("specialDisplayMode").addEventListener("change", (event) => {
    state.specialDisplayMode = event.target.value;
    renderSpecialExpenses();
});
$("closeSpecialModalButton").addEventListener("click", closeSpecialModal);
$("saveSpecialButton").addEventListener("click", saveSpecialExpense);
document.querySelector(".modal-backdrop").addEventListener("click", closeSpecialModal);

document.addEventListener("click", (event) => {

    // ==============================
    // 取引履歴
    // ==============================

    const editTransaction = event.target.closest(
        "[data-edit-transaction]"
    );

    const deleteTransactionButton = event.target.closest(
        "[data-delete-transaction]"
    );
    const editTransfer = event.target.closest("[data-edit-transfer]");
    const deleteTransferButton = event.target.closest("[data-delete-transfer]");

    if (editTransfer) {
        startEditTransfer(editTransfer.dataset.editTransfer);
        return;
    }
    if (deleteTransferButton) {
        deleteTransfer(deleteTransferButton.dataset.deleteTransfer);
        return;
    }

    // ==============================
    // 特別費
    // ==============================

    const editSpecial = event.target.closest(
        "[data-edit-special]"
    );

    const copySpecial = event.target.closest(
        "[data-copy-special]"
    );

    const deleteSpecial = event.target.closest(
        "[data-delete-special]"
    );


    // ==============================
    // 口座
    // ==============================

    const moveAccountUp = event.target.closest(
        "[data-move-account-up]"
    );

    const moveAccountDown = event.target.closest(
        "[data-move-account-down]"
    );

    const editAccount = event.target.closest(
        "[data-edit-account]"
    );

    const deleteAccountButton = event.target.closest(
        "[data-delete-account]"
    );


    // ==============================
    // 種類
    // ==============================

    const editCategory = event.target.closest(
        "[data-edit-category-type]"
    );

    const deleteCategoryButton = event.target.closest(
        "[data-delete-category-type]"
    );


    // ==============================
    // 取引編集
    // ==============================

    if (editTransaction) {
        startEditTransaction(
            editTransaction.dataset.editTransaction
        );
        return;
    }


    // ==============================
    // 取引削除
    // ==============================

    if (deleteTransactionButton) {
        deleteTransaction(
            deleteTransactionButton.dataset.deleteTransaction
        );
        return;
    }


    // ==============================
    // 特別費編集
    // ==============================

    if (editSpecial) {
        openSpecialModal(
            editSpecial.dataset.editSpecial
        );
        return;
    }


    // ==============================
    // 特別費コピー
    // ==============================

    if (copySpecial) {
        copySpecialExpense(
            copySpecial.dataset.copySpecial
        );
        return;
    }


    // ==============================
    // 特別費削除
    // ==============================

    if (deleteSpecial) {
        deleteSpecialExpense(
            deleteSpecial.dataset.deleteSpecial
        );
        return;
    }


    // ==============================
    // 口座を上へ
    // ==============================

    if (moveAccountUp) {
        moveAccount(
            moveAccountUp.dataset.moveAccountUp,
            "up"
        );
        return;
    }


    // ==============================
    // 口座を下へ
    // ==============================

    if (moveAccountDown) {
        moveAccount(
            moveAccountDown.dataset.moveAccountDown,
            "down"
        );
        return;
    }


    // ==============================
    // 口座編集
    // ==============================

    if (editAccount) {
        openAccountModal(
            editAccount.dataset.editAccount
        );
        return;
    }


    // ==============================
    // 口座削除
    // ==============================

    if (deleteAccountButton) {
        deleteAccount(
            deleteAccountButton.dataset.deleteAccount
        );
        return;
    }


    // ==============================
    // 種類編集
    // ==============================

    if (editCategory) {
        openCategoryModal(
            editCategory.dataset.editCategoryType
        );
        return;
    }


    // ==============================
    // 種類削除
    // ==============================

    if (deleteCategoryButton) {
        deleteCategoryType(
            deleteCategoryButton.dataset.deleteCategoryType
        );
        return;
    }

});

// 設定画面：口座・種類
$("newAccountButton").addEventListener("click", () => openAccountModal());
$("closeAccountModalButton").addEventListener("click", closeAccountModal);
$("saveAccountButton").addEventListener("click", saveAccount);

$("newCategoryButton").addEventListener("click", () => openCategoryModal());
$("closeCategoryModalButton").addEventListener("click", closeCategoryModal);
$("saveCategoryButton").addEventListener("click", saveCategory);

$("accountModal").querySelector(".modal-backdrop").addEventListener("click", closeAccountModal);
$("categoryModal").querySelector(".modal-backdrop").addEventListener("click", closeCategoryModal);

document.addEventListener("click", (event) => {
    const editAccount = event.target.closest("[data-edit-account]");
    const deleteAccountButton = event.target.closest("[data-delete-account]");
    const editCategory = event.target.closest("[data-edit-category-type]");
    const deleteCategoryButton = event.target.closest("[data-delete-category-type]");
    const toggleCategoryButton = event.target.closest("[data-toggle-category-type]");

    if (editAccount) openAccountModal(editAccount.dataset.editAccount);
    if (deleteAccountButton) deleteAccount(deleteAccountButton.dataset.deleteAccount);
    if (toggleCategoryButton) {
        toggleCategoryType(
            toggleCategoryButton.dataset.toggleCategoryType,
            toggleCategoryButton.dataset.nextActive === "true"
        );
    }
    if (editCategory) openCategoryModal(editCategory.dataset.editCategoryType);
    if (deleteCategoryButton) deleteCategoryType(deleteCategoryButton.dataset.deleteCategoryType);
});


async function checkLogin() {
    try {
        const { data, error } = await mySupabase.auth.getSession();
        if (error) throw error;

        if (data.session) {
            showAppScreen();
            await initializeApp();
        } else {
            showLoginScreen();
        }
    } catch (error) {
        console.error(error);
        showLoginScreen();
        loginError.textContent = "起動時にエラーが発生しました。";
    }
}

// ============================================================
// STEP12：データバックアップ
// 現在読み込まれている自分のデータだけをJSONとして保存する。
// Supabase上のデータは変更しない。
// ============================================================

function makeBackupFileName() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `MyFirstApp_backup_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
}

function downloadTextFile(fileName, text, mimeType) {
    const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildBackupData() {
    return {
        backup_version: 1,
        app: "MyFirstApp",
        exported_at: new Date().toISOString(),
        user_id: state.user?.id ?? null,
        settings: state.settings,
        accounts: state.accounts,
        categories: state.categories,
        transactions: state.transactions,
        account_transfers: state.transfers,
        special_expenses: state.specialExpenses
    };
}

function exportBackup() {
    const exportMessage = $("exportMessage");
    if (!state.user) {
        exportMessage.textContent = "ログイン後にバックアップできます。";
        return;
    }

    try {
        const backup = buildBackupData();
        const json = JSON.stringify(backup, null, 2);
        const fileName = makeBackupFileName();
        downloadTextFile(fileName, json, "application/json");
        exportMessage.textContent = "バックアップファイルを作成しました。";
    } catch (error) {
        console.error(error);
        exportMessage.textContent = "バックアップを作成できませんでした。";
    }
}

const exportBackupButton = $("exportBackupButton");
if (exportBackupButton) {
    exportBackupButton.addEventListener("click", exportBackup);
}

// ============================================================
// STEP13：データ整合性チェック
// DBを変更せず、現在読み込まれているデータの基本的な整合性だけを確認する。
// ============================================================

function checkDataIntegrity() {
    const el = $("dataIntegrityMessage");
    if (!el) return;

    if (!state.user) {
        el.className = "data-integrity-message error";
        el.textContent = "ログイン後にデータを確認できます。";
        return;
    }

    const errors = [];

    const accountIds = new Set((state.accounts || []).map(a => a.id));
    const categoryIds = new Set((state.categories || []).map(c => c.id));

    (state.transactions || []).forEach(t => {
        if (!t.id) errors.push("取引にIDがありません。");
        if (!t.transaction_date) errors.push("日付がない取引があります。");
        if (!t.name) errors.push("名目がない取引があります。");
        if (!(Number(t.amount) > 0)) errors.push(`金額が不正な取引があります：${t.name || "名称なし"}`);
        if (t.account_id && !accountIds.has(t.account_id)) {
            errors.push(`存在しない口座を参照している取引があります：${t.name || "名称なし"}`);
        }
        if (t.category_id && !categoryIds.has(t.category_id)) {
            errors.push(`存在しない種類を参照している取引があります：${t.name || "名称なし"}`);
        }
        if (!["income", "expense", "opening_balance"].includes(t.transaction_type)) {
            errors.push(`取引種別が不正な取引があります：${t.name || "名称なし"}`);
        }
    });

    (state.accounts || []).forEach(a => {
        if (!a.id || !a.name) errors.push("口座にIDまたは名前がありません。");
        if (Number(a.balance) < 0) errors.push(`口座残高がマイナスです：${a.name}`);
    });

    (state.categories || []).forEach(c => {
        if (!c.id || !c.name) errors.push("種類にIDまたは名前がありません。");
        if (!["expense", "income"].includes(c.transaction_type || "expense")) {
            errors.push(`種類の取引区分が不正です：${c.name || "名称なし"}`);
        }
    });

    (state.specialExpenses || []).forEach(s => {
        if (!s.id || !s.name) errors.push("特別費にIDまたは名前がありません。");
        if (Number(s.planned_amount) < 0 || Number(s.actual_amount) < 0) {
            errors.push(`特別費の金額が不正です：${s.name || "名称なし"}`);
        }
    });

    if (errors.length) {
        el.className = "data-integrity-message error";
        el.innerHTML = `<strong>確認結果：要確認</strong><ul class="integrity-list">${errors.slice(0, 10).map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`;
        if (errors.length > 10) {
            el.innerHTML += `<div>ほか ${errors.length - 10} 件あります。</div>`;
        }
        return;
    }

    el.className = "data-integrity-message ok";
    el.innerHTML = `<strong>確認結果：問題ありません</strong><br>現在読み込まれているデータの基本的な整合性を確認しました。`;
}

const checkDataIntegrityButton = $("checkDataIntegrityButton");
if (checkDataIntegrityButton) {
    checkDataIntegrityButton.addEventListener("click", checkDataIntegrity);
}

// ============================================================
// STEP14：バックアップからの復元
// ・JSONを読み込んで検証→プレビュー→明示確認→DBへ反映
// ・現在ログインしているユーザー自身のデータだけを対象にする
// ・バックアップ内のuser_idが現在ユーザーと一致しない場合は拒否
// ・既存データを削除してから復元する方式は採用せず、upsertで反映する
// ============================================================

let selectedBackup = null;

const backupFileInput = $("backupFileInput");
const selectBackupFileButton = $("selectBackupFileButton");
const backupFileName = $("backupFileName");
const previewRestoreButton = $("previewRestoreButton");
const restorePreview = $("restorePreview");
const restoreBackupButton = $("restoreBackupButton");
const restoreMessage = $("restoreMessage");

function setRestoreMessage(message, isError = false) {
    if (!restoreMessage) return;
    restoreMessage.textContent = message;
    restoreMessage.className = isError ? "success-message error-message" : "success-message";
}

function validateBackupShape(data) {
    if (!data || typeof data !== "object") return "JSONの内容が正しくありません。";
    if (data.app !== "MyFirstApp") return "MyFirstAppのバックアップではありません。";
    if (data.backup_version !== 1) return "対応していないバックアップ形式です。";
    if (!data.user_id || !state.user?.id || data.user_id !== requireCurrentUserId()) {
        return "現在ログインしているユーザーのバックアップではありません。";
    }

    // 旧形式のバックアップにはaccount_transfersがないため空配列として扱う。
    if (data.account_transfers === undefined) data.account_transfers = [];
    const arrays = ["accounts", "categories", "transactions", "account_transfers", "special_expenses"];
    for (const key of arrays) {
        if (!Array.isArray(data[key])) return `${key} のデータ形式が正しくありません。`;
    }
    if (!data.settings || typeof data.settings !== "object" || Array.isArray(data.settings)) {
        return "設定データの形式が正しくありません。";
    }

    const accountIds = new Set();
    for (const a of data.accounts) {
        if (!a.id || !a.name) return "口座データにIDまたは名前がありません。";
        if (accountIds.has(a.id)) return `口座IDが重複しています：${a.id}`;
        accountIds.add(a.id);
        if (Number(a.balance) < 0) return `口座残高が不正です：${a.name}`;
    }

    const categoryIds = new Set();
    for (const c of data.categories) {
        if (!c.id || !c.name) return "種類データにIDまたは名前がありません。";
        if (categoryIds.has(c.id)) return `種類IDが重複しています：${c.id}`;
        categoryIds.add(c.id);
        if (!["expense","income"].includes(c.transaction_type || "expense")) {
            return `種類の取引区分が不正です：${c.name}`;
        }
    }

    const txIds = new Set();
    for (const t of data.transactions) {
        if (!t.id || !t.transaction_date || !t.name) return "取引データに必須項目がありません。";
        if (txIds.has(t.id)) return `取引IDが重複しています：${t.id}`;
        txIds.add(t.id);
        if (!(Number(t.amount) > 0)) return `取引金額が不正です：${t.name}`;
        if (!["income","expense","opening_balance"].includes(t.transaction_type)) {
            return `取引種別が不正です：${t.name}`;
        }
        if (t.account_id && !accountIds.has(t.account_id)) return `存在しない口座を参照しています：${t.name}`;
        if (t.category_id && !categoryIds.has(t.category_id)) return `存在しない種類を参照しています：${t.name}`;
    }

    const transferIds = new Set();
    for (const t of data.account_transfers) {
        if (!t.id || !t.transfer_date) return "チャージデータに必須項目がありません。";
        if (transferIds.has(t.id)) return `チャージIDが重複しています：${t.id}`;
        transferIds.add(t.id);
        if (!(Number(t.amount) > 0)) return "チャージ金額が不正です。";
        if (!accountIds.has(t.from_account_id) || !accountIds.has(t.to_account_id)) return "チャージが存在しない口座を参照しています。";
        if (String(t.from_account_id) === String(t.to_account_id)) return "チャージ元とチャージ先が同じ口座です。";
    }

    for (const s of data.special_expenses) {
        if (!s.id || !s.name) return "特別費データに必須項目がありません。";
        if (Number(s.planned_amount) < 0 || Number(s.actual_amount) < 0) {
            return `特別費の金額が不正です：${s.name}`;
        }
    }

    if (Number(data.settings.payday_day) < 1 || Number(data.settings.payday_day) > 31) {
        return "給料日が不正です。";
    }
    if (Number(data.settings.living_budget) < 0 || Number(data.settings.savings_balance) < 0) {
        return "設定の金額が不正です。";
    }
    return null;
}

function renderRestorePreview(data) {
    restorePreview.innerHTML = `
        <strong>復元内容</strong>
        <ul>
            <li>口座：${data.accounts.length}件</li>
            <li>種類：${data.categories.length}件</li>
            <li>取引：${data.transactions.length}件</li>
            <li>特別費：${data.special_expenses.length}件</li>
            <li>給料日：${escapeHtml(String(data.settings.payday_day))}日</li>
            <li>貯金額：¥${Number(data.settings.savings_balance || 0).toLocaleString()}</li>
        </ul>
        <p>※復元実行前に、現在のデータをSTEP12のバックアップ機能で保存してください。</p>
    `;
}

if (selectBackupFileButton && backupFileInput) {
    selectBackupFileButton.addEventListener("click", () => backupFileInput.click());

    backupFileInput.addEventListener("change", async () => {
        selectedBackup = null;
        previewRestoreButton.disabled = true;
        restoreBackupButton.disabled = true;
        restorePreview.innerHTML = "";
        setRestoreMessage("");

        const file = backupFileInput.files?.[0];
        if (!file) return;

        backupFileName.textContent = file.name;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            const error = validateBackupShape(data);
            if (error) {
                setRestoreMessage(error, true);
                return;
            }
            selectedBackup = data;
            previewRestoreButton.disabled = false;
            setRestoreMessage("バックアップを読み込みました。まず「復元内容を確認」を押してください。");
        } catch (error) {
            console.error(error);
            setRestoreMessage("バックアップJSONを読み込めませんでした。", true);
        }
    });
}

if (previewRestoreButton) {
    previewRestoreButton.addEventListener("click", () => {
        if (!selectedBackup) return;
        renderRestorePreview(selectedBackup);
        restoreBackupButton.disabled = false;
    });
}

async function restoreBackup() {
    if (!selectedBackup || !state.user) return;

    const latestError = validateBackupShape(selectedBackup);
    if (latestError) {
        setRestoreMessage(latestError, true);
        return;
    }

    const confirmed = window.confirm(
        "このバックアップのデータを現在の家計簿へ反映します。\n\n" +
        "先に現在のデータをバックアップしましたか？\n\n" +
        "この操作は元に戻すボタンがありません。続行しますか？"
    );
    if (!confirmed) return;

    restoreBackupButton.disabled = true;
    previewRestoreButton.disabled = true;
    setRestoreMessage("復元しています。画面を閉じないでください。");

    try {
        // 既存チャージを先に削除して残高への影響を戻してから、
        // バックアップ内の口座残高とチャージ履歴を再適用する。
        const { error: clearTransfersError } = await mySupabase
            .from("account_transfers")
            .delete()
            .eq("user_id", requireCurrentUserId());
        if (clearTransfersError) throw clearTransfersError;

        const settingsPayload = {
            user_id: requireCurrentUserId(),
            payday_day: Number(selectedBackup.settings.payday_day),
            living_budget: Number(selectedBackup.settings.living_budget || 0),
            savings_balance: Number(selectedBackup.settings.savings_balance || 0)
        };

        const { error: settingsError } = await mySupabase
            .from("settings")
            .upsert(settingsPayload, { onConflict: "user_id" });
        if (settingsError) throw settingsError;

        const accounts = selectedBackup.accounts.map((a, index) => ({
    id: a.id,
    user_id: requireCurrentUserId(),
    name: a.name,
    balance: Number(a.balance),

    // display_orderがある新しいバックアップならその順番を使用。
    // 古いバックアップなら、バックアップ内の並び順をそのまま使用。
    display_order:
        Number.isFinite(Number(a.display_order))
            ? Number(a.display_order)
            : index + 1,

    created_at: a.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
}));
        if (accounts.length) {
            const { error } = await mySupabase.from("accounts").upsert(accounts, { onConflict: "id" });
            if (error) throw error;
        }

        const categories = selectedBackup.categories.map(c => ({
            id: c.id,
            user_id: requireCurrentUserId(),
            type: c.type,
            name: c.name,
            is_active: c.is_active !== false,
            transaction_type: c.transaction_type || "expense",
            created_at: c.created_at || new Date().toISOString()
        }));
        if (categories.length) {
            const { error } = await mySupabase.from("categories").upsert(categories, { onConflict: "id" });
            if (error) throw error;
        }

        const transactions = selectedBackup.transactions.map(t => ({
            id: t.id,
            user_id: requireCurrentUserId(),
            account_id: t.account_id || null,
            transaction_date: t.transaction_date,
            transaction_type: t.transaction_type,
            category_id: t.category_id || null,
            name: t.name,
            amount: Number(t.amount),
            memo: t.memo ?? null,
            created_at: t.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString()
        }));
        if (transactions.length) {
            const { error } = await mySupabase.from("transactions").upsert(transactions, { onConflict: "id" });
            if (error) throw error;
        }

        const transfers = (selectedBackup.account_transfers || []).map(t => ({
            id: t.id,
            user_id: requireCurrentUserId(),
            from_account_id: t.from_account_id,
            to_account_id: t.to_account_id,
            transfer_date: t.transfer_date,
            amount: Number(t.amount),
            memo: t.memo ?? null,
            created_at: t.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString()
        }));
        if (transfers.length) {
            const { error } = await mySupabase.from("account_transfers").upsert(transfers, { onConflict: "id" });
            if (error) throw error;
        }

        const specialExpenses = selectedBackup.special_expenses.map(s => ({
            id: s.id,
            user_id: requireCurrentUserId(),
            planned_date: s.planned_date || null,
            name: s.name,
            planned_amount: Number(s.planned_amount || 0),
            actual_amount: Number(s.actual_amount || 0),
            memo: s.memo ?? null,
            created_at: s.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString()
        }));
        if (specialExpenses.length) {
            const { error } = await mySupabase.from("special_expenses").upsert(specialExpenses, { onConflict: "id" });
            if (error) throw error;
        }

        // DBへの反映後、最新値を再取得して画面を同期。
        await Promise.all([
            loadSettings(),
            loadAccounts(),
            loadCategories(),
            loadTransactions(),
            loadTransfers(),
            loadSpecialExpenses()
        ]);
        renderAll();

        setRestoreMessage("復元が完了しました。現在の画面も更新しました。");
        restorePreview.innerHTML = "";
        backupFileInput.value = "";
        backupFileName.textContent = "";
        selectedBackup = null;
    } catch (error) {
        console.error("restoreBackup error:", error);
        setRestoreMessage(`復元できませんでした：${error.message || "不明なエラー"}`, true);
    } finally {
        previewRestoreButton.disabled = !selectedBackup;
        restoreBackupButton.disabled = !selectedBackup;
    }
}

if (restoreBackupButton) {
    restoreBackupButton.addEventListener("click", restoreBackup);
}

// ============================================================
// STEP15：正式な種類ルール
// 「種類」は categories.type（Excel D列「種別」）を表示する。
// is_active=false の過去専用カテゴリは入力候補から除外する。
// ============================================================
const CATEGORY_RULE_VERSION = 15;

checkLogin();

// ============================================================
// iPad用テンキー
// iPadのSafariにはiPhoneのような大きなテンキーがないため、
// 金額入力欄をタップしたときだけ画面内にテンキーを表示する。
// iPhone・PCでは今まで通り（iPhoneは標準テンキー）。
// ============================================================
(function setupIPadAmountKeypad() {
    const isIPad =
        /iPad/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!isIPad) return;

    const amountInputIds = [
        "transactionAmount",
        "transferAmount",
        "livingBudgetSetting",
        "savingsBalanceSetting",
        "accountBalance",
        "specialPlanned",
        "specialActual",
        "specialAddAmount"
    ];
    const amountInputs = amountInputIds
        .map((id) => document.getElementById(id))
        .filter(Boolean);
    if (!amountInputs.length) return;

    let activeInput = null;

    const keypad = document.createElement("div");
    keypad.id = "amountKeypad";
    keypad.className = "amount-keypad hidden";
    keypad.setAttribute("aria-label", "金額入力テンキー");

    const header = document.createElement("div");
    header.className = "amount-keypad-header";

    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "amount-keypad-action";
    clearButton.textContent = "クリア";

    const doneButton = document.createElement("button");
    doneButton.type = "button";
    doneButton.className = "amount-keypad-action amount-keypad-done";
    doneButton.textContent = "完了";

    header.append(clearButton, doneButton);
    keypad.appendChild(header);

    const keys = document.createElement("div");
    keys.className = "amount-keypad-keys";
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "backspace"]
        .forEach((key) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "amount-keypad-key";
            button.dataset.key = key;
            button.textContent = key === "backspace" ? "⌫" : key;
            if (key === "backspace") {
                button.setAttribute("aria-label", "1文字消す");
            }
            keys.appendChild(button);
        });
    keypad.appendChild(keys);
    document.body.appendChild(keypad);

    function notifyInput() {
        if (!activeInput) return;
        activeInput.dispatchEvent(new Event("input", { bubbles: true }));
        activeInput.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function setValue(value) {
        if (!activeInput) return;
        activeInput.value = value.replace(/^0+(?=\d)/, "").slice(0, 12);
        notifyInput();
    }

    function pressKey(key) {
        if (!activeInput) return;
        const current = String(activeInput.value || "");
        if (key === "backspace") {
            setValue(current.slice(0, -1));
        } else if (current.replace(/\D/g, "").length < 12) {
            setValue(current + key);
        }
    }

    function showKeypad(input) {
        activeInput = input;
        keypad.classList.remove("hidden");
        document.body.classList.add("amount-keypad-open");
        window.setTimeout(() => {
            input.scrollIntoView({ block: "center", behavior: "smooth" });
        }, 50);
    }

    function hideKeypad() {
        keypad.classList.add("hidden");
        document.body.classList.remove("amount-keypad-open");
        activeInput = null;
    }

    amountInputs.forEach((input) => {
        // 標準キーボードを出さず、画面内テンキーで入力する
        input.readOnly = true;
        input.setAttribute("inputmode", "none");
        input.addEventListener("focus", () => showKeypad(input));
        input.addEventListener("click", () => showKeypad(input));
        // 外付けキーボードでも入力できるようにする
        input.addEventListener("keydown", (event) => {
            if (/^\d$/.test(event.key)) {
                event.preventDefault();
                pressKey(event.key);
            } else if (event.key === "Backspace") {
                event.preventDefault();
                pressKey("backspace");
            } else if (event.key === "Enter" || event.key === "Escape") {
                hideKeypad();
                input.blur();
            }
        });
    });

    // テンキーを押しても入力欄のフォーカスを外さない
    keypad.addEventListener("pointerdown", (event) => {
        event.preventDefault();
    });
    keys.addEventListener("click", (event) => {
        const button = event.target.closest(".amount-keypad-key");
        if (button) pressKey(button.dataset.key);
    });
    clearButton.addEventListener("click", () => setValue(""));
    doneButton.addEventListener("click", () => {
        const input = activeInput;
        hideKeypad();
        if (input) input.blur();
    });

    // 金額欄以外へ移動したら閉じる
    document.addEventListener("focusin", (event) => {
        if (activeInput && !amountInputs.includes(event.target)) {
            hideKeypad();
        }
    });
    document.addEventListener("pointerdown", (event) => {
        if (
            activeInput &&
            !keypad.contains(event.target) &&
            !amountInputs.includes(event.target)
        ) {
            hideKeypad();
        }
    });
})();
