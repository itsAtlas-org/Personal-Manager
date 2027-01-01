// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Chinese, in simplified characters, as PM's rules read it. Each row is what the rules know in English
//! and the Chinese that says it. Chinese has no spaces: the longest phrase that begins at a character is
//! taken, and what no phrase takes stays together as it was typed.

use super::Item;

/// Phrases that only hold a sentence together. Single characters of that kind are in [`SINGLE`], for they
/// are in names as well.
pub(super) const DROPPED: &str =
    "一下 帮我 请问 可以 应该 需要 已经 现在 这个 那些 这些 就是 还是 或者 因为 所以 \
但是 如果 然后 以及 关于 一些 所有 全部 哪里的 麻烦 您好 会计";

/// Characters that say something, or nothing, by themselves. They stay in what is left over when they
/// stand inside a word ("张和平") and go from its ends ("和小明的").
pub(super) const SINGLE: &[(char, &str)] = &[
    ('我', "my"),
    ('有', "have"),
    ('谁', "who"),
    ('几', "how many"),
    ('哪', "which"),
    ('它', "it"),
    ('她', "her"),
    ('他', "his"),
    ('忙', "busy"),
    ('别', "not"),
    ('没', "not"),
    ('加', "add"),
    ('吗', "?"),
    ('呢', "?"),
    ('嘛', "?"),
    ('的', ""),
    ('了', ""),
    ('是', ""),
    ('在', ""),
    ('和', ""),
    ('与', ""),
    ('跟', ""),
    ('把', ""),
    ('给', ""),
    ('请', ""),
    ('吧', ""),
    ('啊', ""),
    ('呀', ""),
    ('也', ""),
    ('都', ""),
    ('就', ""),
    ('还', ""),
    ('很', ""),
    ('到', ""),
    ('从', ""),
    ('对', ""),
    ('要', ""),
    ('想', ""),
    ('会', ""),
    ('能', ""),
    ('那', ""),
    ('这', ""),
    ('你', ""),
    ('您', ""),
    ('个', ""),
    ('去', ""),
    ('来', ""),
    ('做', ""),
    ('说', ""),
    ('过', ""),
    ('得', ""),
    ('为', ""),
];

pub(super) const PHRASES: &[(&str, &str)] = &[
    // Days and times. Weekdays and numbers are read by `number`.
    ("today", "今天|今日|今儿"),
    ("tomorrow", "明天|明日|明儿"),
    ("tomorrow morning", "明早|明天早上|明天上午"),
    ("tomorrow evening", "明晚|明天晚上"),
    ("after tomorrow", "后天"),
    ("in 3 days", "大后天"),
    ("yesterday", "昨天|昨日|昨晚"),
    ("before yesterday", "前天"),
    ("tonight", "今晚|今天晚上|今夜"),
    ("by today", "今天之前|今天前|今天内|今天以内"),
    ("by tomorrow", "明天之前|明天前|明天以前"),
    ("good morning", "早上好|早安"),
    ("morning", "早上|上午|早晨|清晨"),
    ("noon", "中午|正午"),
    ("afternoon", "下午"),
    ("evening", "晚上|傍晚"),
    ("midnight", "午夜|半夜"),
    ("later", "晚一点|晚点|晚些|往后"),
    ("earlier", "早一点|早点|提早"),
    ("half", "半小时|半个小时"),
    ("this month", "这个月|本月|这月"),
    ("next month", "下个月|下月"),
    ("last month", "上个月|上月"),
    ("this year", "今年"),
    ("next year", "明年"),
    ("last year", "去年"),
    ("weekend", "周末"),
    ("the next few days", "这几天|最近几天|接下来几天|未来几天"),
    ("the last few days", "过去几天|前几天"),
    ("by", "截至|不晚于"),
    ("every day", "每天"),
    // Who, and how a question is asked.
    ("our", "我们|咱们"),
    ("my", "我的|自己的"),
    ("me", "给我"),
    ("his", "他的"),
    ("her", "她的"),
    ("their", "他们|她们|他们的"),
    ("it", "这件事|那件事|这事|那事"),
    ("that", "那个"),
    ("again", "再次|又一次"),
    ("what", "什么|啥|哪些|哪个|哪一个|哪几个"),
    ("what day", "哪天|哪一天|星期几|周几|几号"),
    ("when", "什么时候|何时|几点|啥时候"),
    ("where", "哪里|哪儿|什么地方"),
    ("why", "为什么|为何|怎么回事"),
    ("how do i", "我怎么|我如何|怎么才能|如何"),
    ("how", "怎么|怎样"),
    ("how about", "怎么样"),
    ("how many", "多少|几个"),
    ("nothing", "没什么"),
    ("no", "没有|不要|不用|无需"),
    ("not anymore", "不再"),
    ("do i have", "我有|有没有|我还有"),
    ("what do i have on schedule", "有什么安排|有什么计划|有什么事|有啥事|有哪些安排|有啥安排|有什么要做"),
    ("have meeting", "有会"),
    ("what meeting", "什么会|哪些会"),
    ("meeting", "个会"),
    ("what meeting", "什么会议|哪些会议"),
    ("meeting", "个会议"),
    ("call", "打电话|打个电话|致电"),
    // Tasks.
    ("tasks", "任务|待办|待办事项|代办"),
    ("to do list", "待办清单|任务清单"),
    ("is due", "到期"),
    ("overdue", "逾期|过期|超期"),
    ("deadline", "截止|截止日期|截止时间|最后期限|期限"),
    ("is left", "还剩|剩下|剩余"),
    ("blocked", "阻塞|受阻"),
    ("planned", "计划好"),
    ("priorities", "优先级|优先事项|重点"),
    ("i need to do", "我要做什么|我需要做什么|要做的事|要做的事情|要做哪些"),
    ("done", "做好了|搞定了|弄完了|办好了|搞定|标为完成|标记为完成"),
    ("finished", "写完|写好|写完了|写好了|做完|完成|做完了|完成了|已完成"),
    ("did i finish", "完成了什么|完成了哪些|做完了什么|做完了哪些"),
    ("did i do", "做了什么|做了哪些|干了什么|做了些什么|干了啥"),
    ("not done", "没完成|没做|未完成|没做完|还没做|没做的|没有完成|还没完成"),
    // Milestones, projects, flags.
    ("milestone", "里程碑"),
    ("projects", "项目"),
    ("progress", "进度|进展"),
    ("status", "状态"),
    ("stuck", "卡住|停滞|卡在"),
    ("neglecting", "忽略|忽视"),
    ("flagged", "标记的|已标记"),
    ("urgent", "紧急|最急|着急"),
    ("attention", "注意"),
    // Health.
    ("sleep", "睡眠"),
    ("slept", "睡了|睡得"),
    ("how many steps", "多少步|几步"),
    ("step count", "步数"),
    ("workouts", "锻炼|健身"),
    ("heart rate", "心率"),
    ("weight", "体重"),
    ("calories", "卡路里"),
    ("my health", "我的健康"),
    ("mood", "心情|情绪"),
    // The calendar.
    ("calendar", "日历"),
    ("schedule", "日程|日程表|行程|时间表"),
    ("schedule", "的安排"),
    ("meeting", "会议|开会|会面|碰头|例会|见面"),
    ("event", "活动"),
    ("appointment", "预约|约会"),
    ("am i free", "有空|空闲|有时间|有没有空|有没有时间"),
    ("busy", "很忙|忙不忙"),
    ("invited", "受邀"),
    ("invitation", "邀请|请柬"),
    ("upcoming", "即将|接下来"),
    ("trip", "旅行|出差|旅游|旅程"),
    ("flight", "航班|机票|飞机"),
    // Chats.
    ("chat", "聊天"),
    ("conversation", "对话"),
    ("we discussed", "我们讨论过|我们聊过|我们谈过|我们讨论的|我们聊的|我们说过"),
    ("i told you", "我告诉过你|我跟你说过|我和你说过|我告诉你"),
    ("you said", "你说过|你告诉我|你告诉过我"),
    // Files.
    ("files", "文件"),
    ("documents", "文档"),
    ("folder", "文件夹"),
    ("spreadsheet", "表格|电子表格"),
    ("drive", "网盘|云盘|云端硬盘"),
    ("uploaded", "上传"),
    ("imported", "导入"),
    // People.
    ("contacts", "联系人"),
    ("address book", "通讯录"),
    ("birthday", "生日"),
    ("phone number", "电话号码|手机号|手机号码|电话"),
    ("s number", "的电话|的号码|的手机号|的电话号码"),
    ("number", "号码"),
    ("email address", "邮箱地址|邮件地址|电子邮箱|的邮箱"),
    ("s address", "的地址|的住址|住在哪|住哪"),
    ("address", "地址|住址"),
    ("friends", "朋友"),
    ("family", "家人"),
    ("colleagues", "同事"),
    ("relatives", "亲戚"),
    ("mother", "妈妈|母亲|老妈"),
    ("father", "爸爸|父亲|老爸"),
    ("sister", "姐姐|妹妹"),
    ("brother", "哥哥|弟弟"),
    ("wife", "妻子|老婆|太太"),
    ("husband", "丈夫|老公|先生"),
    ("boss", "老板|领导"),
    ("last met", "上次见|最后一次见|上一次见|上次见到"),
    ("last spoke", "上次联系|上次聊|上次说话"),
    ("haven t seen", "好久没见|很久没见|好久不见|多久没见|许久没见"),
    ("lost touch", "好久没联系|很久没联系|没联系"),
    ("met", "见了|见过|见到"),
    // The pinboard, and what PM knows of them.
    ("pinboard", "便签板|钉板|软木板"),
    ("notes", "笔记|便签|便利贴|备忘|备忘录"),
    ("my preferences", "我的偏好|我的喜好"),
    ("know about me", "了解我|知道我什么|关于我的什么"),
    // Mail.
    ("email", "邮件|电邮"),
    ("inbox", "收件箱"),
    ("message", "消息"),
    ("unread", "未读|没读"),
    ("new mail", "新邮件"),
    ("reply", "回复|回信"),
    ("replied", "回复了|回了"),
    ("need to reply", "要回复|需要回复|该回复|要回的|得回复"),
    ("haven t replied", "我还没回复|我没回复|我还没回"),
    ("hasn t replied", "还没回复我|没回复我|没回我|还没回我"),
    ("waiting on me", "等我回复|等着我|在等我|等我的"),
    ("waiting for a reply", "等回复|等待回复|等答复"),
    ("am i waiting", "我在等|我还在等"),
    ("wrote to me", "给我写|写给我"),
    ("sent me", "发给我|给我发|给我发了"),
    // The whole picture.
    ("focus on", "专注于|专注|关注什么|集中精力"),
    ("what s important", "什么重要|什么最重要"),
    ("recently", "最近"),
    ("what s going on", "怎么回事儿|发生了什么|最近怎么样|最近什么情况"),
    ("plan my day", "规划今天|计划今天|安排今天|规划我的一天|安排我的一天|计划我的一天"),
    ("plan my week", "规划这周|计划这周|安排这周|规划本周|计划本周|安排本周|规划我的一周"),
    ("overview", "概览|总览|概况|总结一下"),
    ("what did i miss", "我错过了什么|错过了什么|漏了什么"),
    ("am i forgetting", "忘了什么|忘记了什么"),
    ("what should i do", "该做什么|应该做什么|要做什么|需要做什么|该干什么|该干嘛|要干什么|做什么好"),
    ("what s new", "有什么新鲜事|有什么新消息|有什么新的|有什么新情况"),
    ("most important", "最重要|最要紧"),
    ("most urgent", "最紧急"),
    ("should i do first", "先做什么|先做哪个|先做哪件|首先做什么|先干什么|先处理"),
    ("should i do next", "接下来做什么|下一步做什么|下一步"),
    // What was.
    ("did", "之前|以前"),
    ("had", "开了|参加了|参加过"),
    ("so far", "到目前为止|迄今"),
    ("happened", "发生"),
    // Watched documents.
    ("latest", "最新"),
    ("was added", "新增了|新添加|添加了|加了什么"),
    ("any changes", "变化|变动|改动"),
    ("updates", "更新"),
    ("watched", "关注的文档|监控的"),
    // Changing something.
    ("move to", "改到|移到|挪到|移动到|调到|改成|改为"),
    ("postpone", "推迟|延后|推迟到|延后到|延期"),
    ("move", "提前|提前到"),
    ("delete", "删除|删掉|删了"),
    ("remove", "移除|去掉"),
    ("add", "添加|新增|加上|加一个|加个|增加"),
    ("rename", "重命名|改名"),
    ("undo", "撤销|撤回"),
    ("pause", "暂停"),
    ("resume", "恢复|继续"),
    ("cancel", "取消"),
    ("reopen", "重新打开"),
    ("open", "打开"),
    ("show", "显示|看看|给我看|给我看看|查看"),
    ("find", "查找|搜索|找到|找一下"),
    ("tell me", "告诉我"),
    (
        "add task",
        "添加任务|新建任务|新增任务|加个任务|加一个任务|添加一个任务|创建任务|增加任务|添加待办|新建待办|\
         新增待办|加个待办|添加一个待办|新建一个任务|创建一个任务",
    ),
    ("new task", "新任务|新待办"),
    ("remind me to", "提醒我|记得提醒我|请提醒我|到时候提醒我"),
    (
        "add an event",
        "新建日程|添加日程|添加会议|新建会议|新建活动|添加活动|创建日程|创建会议|添加一个会议|新建一个会议|\
         加个会|加个会议|添加到日历|加到日历",
    ),
    ("schedule a meeting", "安排会议|安排一个会议|预约会议|安排个会|安排一次会议"),
];

pub(super) const APART: &[(&str, &str)] = &[
    ("we discussed", "我们…讨论|我们…聊了|我们…谈了"),
    ("what did i do", "我…做了什么|我…干了什么"),
    (
        "do i have",
        "我…有什么|我…有哪些|我…有几个|我…有没有|我…还有",
    ),
    ("last met", "上次…见|最后一次…见"),
    ("am i free", "我…有空|我…有时间"),
    ("focus on", "专注…什么|关注…什么"),
    ("due", "什么时候…交|什么时候…截止"),
];

fn digit(c: &str) -> Option<u32> {
    Some(match c {
        "零" | "〇" => 0,
        "一" => 1,
        "二" | "两" => 2,
        "三" => 3,
        "四" => 4,
        "五" => 5,
        "六" => 6,
        "七" => 7,
        "八" => 8,
        "九" => 9,
        _ => return None,
    })
}

/// The number `items` begin with, and how many of them it takes: "3", "三", "二十五".
fn counted(items: &[Item]) -> Option<(usize, u32)> {
    let first = items.first()?.word()?;
    if first.bytes().all(|b| b.is_ascii_digit()) {
        return Some((1, first.parse().ok()?));
    }
    let word = |at: usize| items.get(at).and_then(Item::word);
    let (mut used, mut n) = match digit(first) {
        Some(n) => (1, n),
        None if first == "十" => (0, 1),
        None => return None,
    };
    if word(used) == Some("十") {
        n *= 10;
        used += 1;
        if let Some(ones) = word(used).and_then(digit) {
            n += ones;
            used += 1;
        }
    }
    Some((used, n))
}

/// Whether `items` begin with the characters of `text`.
fn begins(items: &[Item], text: &str) -> bool {
    let mut at = 0;
    text.chars().all(|c| {
        let mut buffer = [0; 4];
        let fits = items.get(at).and_then(Item::word) == Some(&*c.encode_utf8(&mut buffer));
        at += 1;
        fits
    })
}

/// The first of `texts` that `items` begin with, and how many of them it takes.
fn first_of<T: Copy>(items: &[Item], texts: &[(&str, T)]) -> Option<(usize, T)> {
    texts
        .iter()
        .find(|(text, _)| begins(items, text))
        .map(|(text, meant)| (text.chars().count(), *meant))
}

/// "周五之前" and "5月12日前" are deadlines.
fn with_before(items: &[Item], used: usize, day: String) -> (usize, String) {
    let ends = [("之前", ()), ("以前", ()), ("前", ())];
    match first_of(items.get(used..).unwrap_or_default(), &ends) {
        Some((more, ())) => (used + more, format!("by {day}")),
        None => (used, day),
    }
}

/// Weeks and weekdays, dates, and lengths of time: "下周三", "2027年1月5日", "3天后", "未来两周", "下午三点半".
pub(super) fn number(items: &[Item]) -> Option<(usize, String)> {
    weekday(items)
        .or_else(|| date(items))
        .or_else(|| length(items))
}

fn weekday(items: &[Item]) -> Option<(usize, String)> {
    let (mut used, which) = first_of(
        items,
        &[
            ("下下", "in 2 weeks"),
            ("下个", "next"),
            ("上个", "last"),
            ("这个", "this"),
            ("下", "next"),
            ("上", "last"),
            ("这", "this"),
            ("本", "this"),
        ],
    )
    .unwrap_or((0, ""));
    let (more, ()) = first_of(&items[used..], &[("星期", ()), ("礼拜", ()), ("周", ())])?;
    used += more;
    let days = [
        ("一", "monday"),
        ("二", "tuesday"),
        ("三", "wednesday"),
        ("四", "thursday"),
        ("五", "friday"),
        ("六", "saturday"),
        ("日", "sunday"),
        ("天", "sunday"),
        ("末", "weekend"),
    ];
    if which == "in 2 weeks" {
        return Some((used, which.into()));
    }
    match first_of(&items[used..], &days) {
        Some((more, day)) => Some(with_before(
            items,
            used + more,
            format!("{which} {day}").trim_start().to_owned(),
        )),
        // "周" alone is a surname as often as a week.
        None if !which.is_empty() => Some((used, format!("{which} week"))),
        None => None,
    }
}

fn date(items: &[Item]) -> Option<(usize, String)> {
    let mut used = 0;
    let mut year = None;
    if let Some((n_used, n)) = counted(items) {
        if (1900..2200).contains(&n) && begins(&items[n_used..], "年") {
            year = Some(n);
            used = n_used + 1;
        }
    } else if begins(items, "今年") {
        used = 2;
    }
    let (n_used, month) = counted(items.get(used..)?)?;
    used += n_used;
    if !(1..=12).contains(&month) || !begins(&items[used..], "月") {
        return None;
    }
    used += 1;
    let day = counted(items.get(used..).unwrap_or_default());
    if let Some((n_used, day)) = day.filter(|(_, d)| (1..=31).contains(d)) {
        let end = [("日", ()), ("号", ())];
        used += n_used;
        used += first_of(items.get(used..).unwrap_or_default(), &end).map_or(0, |(n, ())| n);
        let written = match year {
            Some(year) => format!("{year}-{month}-{day}"),
            None => format!("{day}-{month}"),
        };
        return Some(with_before(items, used, written));
    }
    let name = super::MONTHS[usize::try_from(month).ok()? - 1];
    Some(match year {
        Some(year) => (used, format!("{name} {year}")),
        None => (used, name.to_owned()),
    })
}

fn length(items: &[Item]) -> Option<(usize, String)> {
    let which = first_of(
        items,
        &[
            ("未来", "next"),
            ("接下来", "next"),
            ("今后", "next"),
            ("过去", "last"),
            ("最近", "last"),
            ("前", "last"),
        ],
    );
    let (at, which) = which.map_or((0, None), |(used, which)| (used, Some(which)));
    let (n_used, n) = counted(items.get(at..)?)?;
    let mut used = at + n_used;
    let (more, unit) = first_of(
        items.get(used..)?,
        &[
            ("个星期", "weeks"),
            ("个礼拜", "weeks"),
            ("个月", "months"),
            ("个小时", "hours"),
            ("小时", "hours"),
            ("分钟", "minutes"),
            ("星期", "weeks"),
            ("周", "weeks"),
            ("天", "days"),
            ("年", "years"),
            ("点半", "half"),
            ("点", "oclock"),
        ],
    )?;
    used += more;
    if matches!(unit, "oclock" | "half") {
        // "一点" is a little as often as one o'clock.
        let is_a_little = n == 1 && unit == "oclock" && items[0].word() == Some("一");
        return (which.is_none() && n < 25 && !is_a_little).then(|| (used, format!("{n} {unit}")));
    }
    if let Some(which) = which {
        return Some((used, format!("{which} {n} {unit}")));
    }
    let then = first_of(
        items.get(used..).unwrap_or_default(),
        &[
            ("以后", true),
            ("之后", true),
            ("后", true),
            ("内", true),
            ("以前", false),
            ("之前", false),
            ("前", false),
        ],
    );
    Some(match then {
        Some((more, true)) => (used + more, super::ahead(&n.to_string(), unit)),
        Some((more, false)) => (used + more, super::ago(&n.to_string(), unit)),
        None => (used, format!("{n} {unit}")),
    })
}
