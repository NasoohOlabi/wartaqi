use super::{Language, Reply, clean_words, matches};

pub(super) fn inline_report(lang: Language) -> Reply {
    Reply::Guidance {
        telegram: lang.text(
            "Wartaq can display authorized attendance and student reports in an inline table on the site. Here I can share a plain-text summary.",
            "يمكن لوارتق عرض تقارير الحضور والطلاب المتاحة لحسابك بجدول ضمن المحادثة على الموقع. هون فيني أعطيك ملخّص نصّي.",
        ),
        site: lang.text(
            "Ask for an inline table of attendance or a student report. Wartaq builds the report from records your account can access.",
            "اطلب جدول حضور أو تقرير طالب ضمن المحادثة. يبني وارتق التقرير من السجلات المتاحة لحسابك.",
        ),
    }
}

pub(super) fn no_html(lang: Language) -> &'static str {
    lang.text(
        "I can answer questions from the Wartaq records your account can access.",
        "فيني جاوب عن سجلات وارتق المتاحة لحسابك.",
    )
}

pub(super) fn account(lang: Language) -> Reply {
    Reply::Guidance {
        telegram: lang.text(
            "Open /menu → My account → Profile for account changes. Ask an administrator for help with access.",
            "افتح /menu ثم حسابي ثم الملف الشخصي لتعديل الحساب. اسأل المسؤول للمساعدة في صلاحية الدخول.",
        ),
        site: lang.text(
            "Open Profile in Wartaq to manage your account. Ask an administrator for help with access.",
            "افتح الملف الشخصي في وارتق لإدارة حسابك. اسأل المسؤول للمساعدة في صلاحية الدخول.",
        ),
    }
}

// Inference chooses the topic directly. Only the built-in fallback matches question text.
#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Topic {
    Account,
    Html,
    Greeting,
    Privacy,
    Help,
    Cancellation,
    TakingAttendance,
    ExpiredCode,
    Excused,
    Password,
    Unlinking,
    Language,
    Linking,
    SignIn,
    Offline,
    Export,
    Courses,
    Grades,
    #[serde(alias = "notes")]
    Students,
    Attendance,
    Menu,
}

pub(super) fn guidance(topic: Topic, lang: Language) -> Reply {
    let guidance = |en, ar, web_en, web_ar| Reply::Guidance {
        telegram: lang.text(en, ar),
        site: lang.text(web_en, web_ar),
    };
    match topic {
        Topic::Account => account(lang),
        Topic::Html => inline_report(lang),
        Topic::Greeting => guidance(
            r#"Hello! Ask me about using Wartaq, or open /menu to get started."#,
            r#"أهلاً! اسألني عن استخدام وارتق، أو افتح /menu لنبدأ."#,
            "Hello! Ask me about using Wartaq.",
            "أهلاً! اسألني عن استخدام وارتق.",
        ),
        Topic::Privacy => Reply::Answer(lang.text(
            "Wartaq saves website chats to your account. When inference is enabled, your questions and selected records may go to the model provider. Leave out passwords, codes and phone numbers. Students can only see their own attendance.",
            "يحفظ وارتق محادثات الموقع في حسابك. عند تفعيل النموذج قد تصل أسئلتك وبعض السجلات إلى مزوّد الخدمة. لا ترسل كلمات المرور أو الرموز أو أرقام الهاتف. لا يرى الطالب إلا سجل حضوره.",
        ).into()),
        Topic::Help => guidance(
            r#"Ask how to sign in or use Wartaq. If you’re a student, try “Show my attendance”. Staff can list courses or search for a student. Open /menu for more options."#,
            r#"اسأل كيف تسجّل الدخول أو تستخدم وارتق. إذا كنت طالباً، جرّب «أرني سجل حضوري». يمكن للمعلمين والمسؤولين عرض الدورات أو البحث عن طالب. افتح /menu للمزيد."#,
            "Ask how to use Wartaq. If you’re a student, try “Show my attendance”. Staff can list courses or search for a student.",
            "اسأل كيف تستخدم وارتق. إذا كنت طالباً فجرّب «أرني سجل حضوري». يمكن للمعلمين والمسؤولين عرض الدورات أو البحث عن طالب.",
        ),
        Topic::Cancellation => guidance(
            r#"Send /cancel to leave the current step, then /menu to choose another task."#,
            r#"أرسل /cancel للخروج من الخطوة الحالية، ثم /menu لاختيار مهمة ثانية."#,
            "Choose Cancel on the proposed change to dismiss it.",
            "اختر إلغاء في التغيير المقترح لإغلاقه.",
        ),
        Topic::TakingAttendance => guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة."#,
            "Open Attendance, choose the course and date, then tap Present. Open the student’s name for Excused. Unchecked active members count as absent once the course has a mark on that date.",
            "افتح الحضور واختر الدورة والتاريخ، ثم اضغط حاضر. اضغط اسم الطالب لتسجيله معذوراً. بعد تسجيل أول علامة في هذا التاريخ، يُحسب كل طالب نشط في الدورة بلا علامة غائباً.",
        ),
        Topic::ExpiredCode => Reply::Answer(lang.text(
            r#"A Telegram link code lasts five minutes. Send /cancel then /linkaccount. Sign in and approve again, then send the new eight-digit code by itself in the same private Telegram chat."#,
            r#"رمز ربط تيليغرام صالح لخمس دقائق. أرسل /cancel ثم /linkaccount في تيليغرام. سجّل الدخول ووافق من جديد، ثم أرسل الرمز الجديد من ثمانية أرقام وحده في نفس المحادثة الخاصة."#,
        ).into()),
        Topic::Excused => Reply::Answer(lang.text(
            r#"Excused means the teacher marked the absence as excused. Wartaq counts it separately from Present and Absent."#,
            r#"معذور يعني أن المعلم سجّل غيابك بعذر. وارتق يحسبه بشكل منفصل عن حاضر وغائب."#,
        ).into()),
        Topic::Password => guidance(
            r#"Open /menu → My account → Profile to change your password on the Wartaq website. If you forgot it, ask an administrator for a reset. Never send your password here."#,
            r#"افتح /menu ثم حسابي ثم الملف الشخصي لتغيير كلمة المرور على موقع وارتق. إذا نسيتها، اطلب من المسؤول إعادة تعيينها. لا ترسل كلمة المرور هنا."#,
            "Open Profile to change your password. If you forgot it, ask an administrator for a reset.",
            "افتح الملف الشخصي لتغيير كلمة المرور. إذا نسيتها، اطلب من المسؤول إعادة تعيينها.",
        ),
        Topic::Unlinking => Reply::Answer(lang.text(
            r#"Send /unlink in your private Telegram chat to disconnect it from Wartaq. Messages already delivered to Telegram may remain visible."#,
            r#"أرسل /unlink في محادثة تيليغرام الخاصة لإلغاء ربطها بوارتق. قد تبقى الرسائل التي وصلت إلى تيليغرام ظاهرة."#,
        ).into()),
        Topic::Language => guidance(
            r#"Send /language or use the language button to switch between Arabic and English."#,
            r#"أرسل /language أو اضغط زر اللغة للتبديل بين العربية والإنجليزية."#,
            "Use the language setting to switch between Arabic and English.",
            "استخدم إعداد اللغة للتبديل بين العربية والإنجليزية.",
        ),
        Topic::Linking => Reply::Answer(lang.text(
            r#"In Telegram, send /linkaccount, open Wartaq, sign in and approve the connection. Copy the eight-digit code and send it in the same private Telegram chat within five minutes. Administrators use this browser route."#,
            r#"أرسل /linkaccount في تيليغرام وافتح وارتق، ثم سجّل الدخول ووافق على الربط. انسخ الرمز المؤلف من ثمانية أرقام وأرسله في نفس المحادثة الخاصة خلال خمس دقائق. المسؤول يستخدم الربط عبر المتصفح."#,
        ).into()),
        Topic::SignIn => guidance(
            r#"Send /sharephone and use Telegram’s Share my phone button. A student with one matching active roster record can open their own attendance; teachers can use their verified sign-in number. If it does not work, ask your teacher to check your number, or use /linkaccount."#,
            r#"أرسل /sharephone واضغط زر مشاركة رقم هاتفي في تيليغرام. الطالب الذي يطابق رقمه سجلاً نشطاً واحداً يمكنه فتح حضوره، والمعلم يستخدم رقم دخوله المؤكد. إذا ما زبطت، اطلب من معلمك التأكد من الرقم أو استخدم /linkaccount."#,
            "Sign in to Wartaq with your verified phone number and password. Ask your teacher or an administrator if you need help with access.",
            "سجّل الدخول إلى وارتق برقم هاتفك المؤكّد وكلمة المرور. اسأل معلمك أو المسؤول إذا احتجت للمساعدة في الدخول.",
        ),
        Topic::Offline => Reply::Answer(lang.text(
            r#"Offline attendance and device settings are available on the Wartaq website in your browser. Reconnect to sync pending changes."#,
            r#"الحضور دون إنترنت وإعدادات الجهاز متاحة على موقع وارتق في المتصفح. أعد الاتصال لمزامنة التغييرات المعلّقة."#,
        ).into()),
        Topic::Export => guidance(
            r#"Administrators can open /menu → Courses, choose a course and download its Excel reports. The available reports include grades, students and attendance."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتنزيل تقارير Excel، ومنها الدرجات والطلاب والحضور."#,
            "Administrators can open Courses, choose a course and download its Excel reports for grades, students or attendance.",
            "يمكن للمسؤول فتح الدورات واختيار دورة وتنزيل تقارير الدرجات أو الطلاب أو الحضور بصيغة Excel.",
        ),
        Topic::Courses => guidance(
            r#"An administrator can open /menu → Courses, choose a course and manage its members there. Course levels are captured from the current student level when first enrolled."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وإدارة الطلاب المنتسبين. يُحفظ مستوى الطالب الحالي في الدورة عند تسجيله أول مرة."#,
            "Administrators can manage members on the course’s Membership page. First enrollment starts with the student’s current roster level.",
            "يمكن للمسؤول إدارة الطلاب في صفحة الانتساب للدورة. يبدأ التسجيل الأول بمستوى الطالب الحالي في السجل.",
        ),
        Topic::Grades => guidance(
            r#"An administrator can open /menu → Courses, choose a course and record grades for its students there."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتسجيل علامات طلابها هناك."#,
            "Administrators can open a course and record scores on its Grades page.",
            "يمكن للمسؤول فتح الدورة وتسجيل العلامات في صفحة الدرجات.",
        ),
        Topic::Students => guidance(
            r#"Open /menu → Students, find the student and open their profile. There you can add a tagged note or review history and correct an entry."#,
            r#"افتح /menu ثم الطلاب، وابحث عن الطالب وافتح ملفه. هناك يمكنك إضافة ملاحظة مع وسوم، أو مراجعة السجل وتصحيح إدخال."#,
            "Open Students and select the student to add a tagged note or review and correct a history entry.",
            "افتح الطلاب واختر الطالب لإضافة ملاحظة مع وسوم أو لمراجعة إدخال في السجل وتصحيحه.",
        ),
        Topic::Attendance => guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed. Students can open My attendance to see their own record."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة. يستطيع الطالب فتح حضوري لرؤية سجله."#,
            "Staff can open Attendance and choose the course and date. Students can open My attendance to see their own record.",
            "يمكن للمعلم أو المسؤول فتح الحضور واختيار الدورة والتاريخ. يستطيع الطالب فتح حضوري لرؤية سجله.",
        ),
        Topic::Menu => guidance(
            r#"Open /menu to choose a task. Ask me how to sign in, take attendance, use courses or find a feature. Use /cancel to leave an active workflow first."#,
            r#"افتح /menu واختر المهمة. فيك تسألني كيف تسجّل الدخول أو تسجّل الحضور أو تستخدم الدورات. استخدم /cancel للخروج من أي خطوة مفتوحة أولاً."#,
            "Ask me how to take attendance, use courses or find a Wartaq feature.",
            "اسألني كيف تسجّل الحضور أو تستخدم الدورات أو تصل إلى ميزة في وارتق.",
        ),
    }
}

pub(super) fn canned(question: &str, lang: Language) -> Option<Reply> {
    let question = clean_words(question);
    if matches(
        r#"^(hi|hello|hey|salam|مرحبا|اهلا|هلا|السلام عليكم|سلام|صباح الخير|مسا الخير)$"#,
        &question,
    ) {
        return Some(guidance(Topic::Greeting, lang));
    }
    if matches(
        r#"\b(privacy|who can (?:see|read) my (?:questions|messages))\b|خصوصي|مين بيشوف اسئلتي"#,
        &question,
    ) {
        return Some(guidance(Topic::Privacy, lang));
    }
    if matches(
        r#"^(what can (?:you|this bot) do|help(?: me)?|شو بتقدر تعمل|شو فيني اعمل)$"#,
        &question,
    ) {
        return Some(guidance(Topic::Help, lang));
    }
    if matches(r#"\bcancel\b|الغي الخطوه|الغي العمليه|كيف بلغي"#, &question)
    {
        return Some(guidance(Topic::Cancellation, lang));
    }
    if matches(
        r#"^(?:please )?(?:mark|record)\b.*\b(?:present|absent|excused)\b|^(?:سجل|حط)\s.*(?:حاضر|غائب|غايب|معذور)"#,
        &question,
    ) {
        return Some(guidance(Topic::TakingAttendance, lang));
    }
    if matches(
        r#"\b(show|list|who|what is my|what are my|give me)\b|مين|من غاب|من حضر|اعرض|اريني|شو حضوري"#,
        &question,
    ) {
        return None;
    }
    if matches(r#"\b(code|codes)\b|كود|رمز"#, &question)
        && matches(r#"\b(expired|expire|expires)\b|انته|خلص|صلاحي"#, &question)
    {
        return Some(guidance(Topic::ExpiredCode, lang));
    }
    if matches(
        r#"\bwhat does excused mean\b|شو يعني معذور|ما معني معذور"#,
        &question,
    ) {
        return Some(guidance(Topic::Excused, lang));
    }
    if !matches(
        r#"\b(how|help|guide|steps|where|can i|what is|what are|explain)\b|كيف|شلون|شو الطريقة|كيفيه|وين|ساعدني|مساعده|ما هو|ما هي"#,
        &question,
    ) && !matches(
        r#"\b(expired|expire|lost|forgot|forgotten|reset|missing|problem|trouble|not working|doesnt work|does not work)\b|انته|ضاعت|نسيت|مشكله|ما عم|ما بقدر|ما وصل|ما بيشتغل"#,
        &question,
    ) {
        return None;
    }
    if matches(
        r#"\b(password|passcode)\b|كلمه السر|كلمه المرور|باسورد"#,
        &question,
    ) {
        return Some(guidance(Topic::Password, lang));
    }
    if matches(
        r#"\b(unlink|disconnect|unpair)\b|الغاء الربط|الغي الربط|فك الربط|افصل الحساب"#,
        &question,
    ) {
        return Some(guidance(Topic::Unlinking, lang));
    }
    if matches(
        r#"\b(language|arabic|english)\b|اللغ[ةه]|العربي[ةه]|الانجليزي[ةه]|عربي|انكليزي"#,
        &question,
    ) {
        return Some(guidance(Topic::Language, lang));
    }
    if matches(r#"\b(link|connect|linking)\b|ربط|اربط"#, &question) {
        return Some(guidance(Topic::Linking, lang));
    }
    if matches(
        r#"\b(phone|number|sign in|signin|log in|login|start|account)\b|هاتف|رقم|تسجيل الدخول|سجل دخول|ادخل|حساب"#,
        &question,
    ) {
        return Some(guidance(Topic::SignIn, lang));
    }
    if matches(
        r#"\b(privacy|private|secure|data|questions|messages)\b|خصوصي|سري|بيانات|اسئلتي|رسائلي"#,
        &question,
    ) {
        return Some(guidance(Topic::Privacy, lang));
    }
    if matches(
        r#"\b(offline|internet|browser|website)\b|بدون نت|بدون انترنت|اوفلاين|متصفح|الموقع"#,
        &question,
    ) {
        return Some(guidance(Topic::Offline, lang));
    }
    if matches(
        r#"\b(export|download|excel|report|reports)\b|تصدير|صدر|تحميل|نزل|اكسل|تقارير|تقرير"#,
        &question,
    ) {
        return Some(guidance(Topic::Export, lang));
    }
    if matches(
        r#"\b(enroll|enrol|enrollment|enrolment|membership|members)\b|تسجيل الطلاب|تسجيل طالب|انتساب|عضويه|ضم طالب"#,
        &question,
    ) {
        return Some(guidance(Topic::Courses, lang));
    }
    if matches(
        r#"\b(grade|grades|score|scores|exam|marks)\b|علامه|علامات|درجه|درجات|امتحان"#,
        &question,
    ) {
        return Some(guidance(Topic::Grades, lang));
    }
    if matches(
        r#"\b(note|notes|correction|correct|mistake|history)\b|ملاحظه|ملاحظات|تصحيح|صحح|خطا|السجل"#,
        &question,
    ) {
        return Some(guidance(Topic::Students, lang));
    }
    if matches(
        r#"\b(attendance|present|absent|absence)\b|حضور|غياب|حاضر|غائب"#,
        &question,
    ) {
        return Some(guidance(Topic::Attendance, lang));
    }
    if matches(
        r#"\b(menu|help|wartaq)\b|القائم[ةه]|وارتق|مساعده"#,
        &question,
    ) {
        return Some(guidance(Topic::Menu, lang));
    }
    None
}
