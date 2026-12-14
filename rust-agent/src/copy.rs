use super::{Allowed, Language, Name, clean_words, intent, matches, requests_write};

pub(super) fn inline_report(lang: Language, telegram: bool) -> &'static str {
    if telegram {
        lang.text(
            "The Wartaq site can show a formatted report in the chat. Here I can share reports as text, and eligible accounts can request a course workbook.",
            "يعرض موقع وارتق التقرير منسّقاً ضمن المحادثة. هون فيني أعرضه كنص، والحسابات المخوّلة فيها تطلب ملف Excel للدورة.",
        )
    } else {
        lang.text(
            "Yes. I can show an inline HTML report here using the attendance records you can access.",
            "نعم، فيني أعرض تقرير HTML هون بالمحادثة من سجلات الحضور المتاحة إلك.",
        )
    }
}

pub(super) fn no_html(lang: Language) -> &'static str {
    lang.text(
        "I can answer questions from the Wartaq records your account can access. I can’t run or render arbitrary HTML.",
        "فيني جاوب عن سجلات وارتق المتاحة لحسابك. ما فيني شغّل أو أعرض HTML مخصّص.",
    )
}

pub(super) fn account(lang: Language, telegram: bool) -> &'static str {
    if telegram {
        lang.text(
            "Open /menu → My account → Profile for account changes. Ask an administrator for help with access.",
            "افتح /menu ثم حسابي ثم الملف الشخصي لتعديل الحساب. اسأل المسؤول للمساعدة في صلاحية الدخول.",
        )
    } else {
        lang.text(
            "Open Profile in Wartaq to manage your account. Ask an administrator for help with access.",
            "افتح الملف الشخصي في وارتق لإدارة حسابك. اسأل المسؤول للمساعدة في صلاحية الدخول.",
        )
    }
}

pub(super) fn greeting(subject: &str) -> bool {
    matches(
        r"^(?:hi|hello|hey|salam|مرحبا|اهلا|هلا|السلام عليكم|سلام|صباح الخير|مسا الخير)$",
        subject,
    )
}

pub(super) fn fallback_help(
    question: &str,
    lang: Language,
    telegram: bool,
    catalog: &[Allowed],
) -> Option<String> {
    let subject = intent::words(question);
    let has = |name| catalog.iter().any(|tool| tool.name == name);
    if requests_write(question) || intent::inline_report(&subject) {
        return None;
    }
    if intent::asks_about_html(&subject) {
        return Some(
            if has(Name::GetCourseAttendanceView) && has(Name::ListCourses) {
                inline_report(lang, telegram)
            } else {
                no_html(lang)
            }
            .into(),
        );
    }
    if matches(
        r"^(?:what can (?:you|this bot) do|help(?: me)?|شو بتقدر تعمل|شو فيني اعمل)$",
        &subject,
    ) {
        let capabilities = [
            (
                Name::GetMyAttendance,
                "Show your own attendance.",
                "عرض سجل حضورك.",
            ),
            (Name::ListCourses, "List your courses.", "عرض دوراتك."),
            (
                Name::GetCourseAttendanceView,
                "Check a course session.",
                "مراجعة حضور جلسة.",
            ),
            (
                Name::FindStudents,
                "Find students in your roster.",
                "البحث عن الطلاب ضمن سجلك.",
            ),
        ];
        let mut lines: Vec<_> = capabilities
            .into_iter()
            .filter(|(name, _, _)| has(*name))
            .map(|(_, en, ar)| lang.text(en, ar))
            .collect();
        if telegram {
            lines.push(lang.text("Open /menu for more options.", "افتح /menu للمزيد."));
        }
        return Some(if lines.is_empty() {
            lang.text("Ask for help using Wartaq.", "اسأل عن استخدام وارتق.")
                .into()
        } else {
            lines.join(" ")
        });
    }
    if matches(
        r"\b(password|passcode|sign in phone|verification code)\b|كلم[ةه] (?:السر|المرور)|رقم الدخول|رمز التحقق",
        &subject,
    ) {
        return Some(
            canned(question, lang, telegram)
                .unwrap_or_else(|| account(lang, telegram))
                .into(),
        );
    }
    if (intent::is_attendance(&subject) && !intent::guidance(&subject))
        || matches(
            r"\bhow (?:many|much|often)\b|\bcan (?:i|you) see\b|قديش|كم (?:مرة|عدد)",
            &subject,
        )
    {
        return None;
    }
    canned(question, lang, telegram).map(str::to_owned)
}

fn canned(question: &str, lang: Language, telegram: bool) -> Option<&'static str> {
    let question = clean_words(question);
    let guidance = |en, ar, web_en, web_ar| {
        if telegram {
            lang.text(en, ar)
        } else {
            lang.text(web_en, web_ar)
        }
    };
    if greeting(&question) {
        return Some(guidance(
            r#"Hello! Ask me about using Wartaq, or open /menu to get started."#,
            r#"أهلاً! اسألني عن استخدام وارتق، أو افتح /menu لنبدأ."#,
            "Hello! Ask me about using Wartaq.",
            "أهلاً! اسألني عن استخدام وارتق.",
        ));
    }
    if matches(
        r#"\b(privacy|who can (?:see|read) my (?:questions|messages))\b|خصوصي|مين بيشوف اسئلتي"#,
        &question,
    ) {
        return Some(lang.text(
            r#"The assistant uses the text of some questions to choose where to look. Leave out passwords, codes and phone numbers. Students can only see their own attendance."#,
            r#"يستخدم المساعد نص بعض الأسئلة ليحدد أين يبحث. لا ترسل كلمات المرور أو الرموز أو أرقام الهاتف. الطالب يشوف سجل حضوره فقط."#,
        ));
    }
    if matches(r#"\bcancel\b|الغي الخطوه|الغي العمليه|كيف بلغي"#, &question)
    {
        return Some(guidance(
            r#"Send /cancel to leave the current step, then /menu to choose another task."#,
            r#"أرسل /cancel للخروج من الخطوة الحالية، ثم /menu لاختيار مهمة ثانية."#,
            "Choose Cancel on the proposed change to dismiss it.",
            "اختر إلغاء في التغيير المقترح لإغلاقه.",
        ));
    }
    if matches(
        r#"^(?:please )?(?:mark|record)\b.*\b(?:present|absent|excused)\b|^(?:سجل|حط)\s.*(?:حاضر|غائب|غايب|معذور)"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة."#,
            "Open Attendance, choose the course and date, then tap Present. Open the student’s name for Excused. Unchecked active members count as absent once the course has a mark on that date.",
            "افتح الحضور واختر الدورة والتاريخ، ثم اضغط حاضر. اضغط اسم الطالب لتسجيله معذوراً. بعد تسجيل أول علامة في هذا التاريخ، يُحسب كل طالب نشط في الدورة بلا علامة غائباً.",
        ));
    }
    if matches(
        r#"\b(show|list|who|what is my|what are my|give me)\b|مين|من غاب|من حضر|اعرض|اريني|شو حضوري"#,
        &question,
    ) {
        return None;
    }
    if telegram
        && matches(r#"\b(code|codes)\b|كود|رمز"#, &question)
        && matches(r#"\b(expired|expire|expires)\b|انته|خلص|صلاحي"#, &question)
    {
        return Some(lang.text(
            r#"A link code lasts five minutes. Send /cancel then /linkaccount. Sign in and approve again, then send the new eight-digit code by itself in this same private chat."#,
            r#"رمز الربط صالح لخمس دقائق. أرسل /cancel ثم /linkaccount. سجّل الدخول ووافق من جديد، ثم أرسل الرمز الجديد من ثمانية أرقام وحده في نفس المحادثة الخاصة."#,
        ));
    }
    if matches(
        r#"\bwhat does excused mean\b|شو يعني معذور|ما معني معذور"#,
        &question,
    ) {
        return Some(lang.text(
            r#"Excused means the teacher marked the absence as excused. Wartaq counts it separately from Present and Absent."#,
            r#"معذور يعني أن المعلم سجّل غيابك بعذر. وارتق يحسبه بشكل منفصل عن حاضر وغائب."#,
        ));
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
        return Some(guidance(
            r#"Open /menu → My account → Profile to change your password on the Wartaq website. If you forgot it, ask an administrator for a reset. Never send your password here."#,
            r#"افتح /menu ثم حسابي ثم الملف الشخصي لتغيير كلمة المرور على موقع وارتق. إذا نسيتها، اطلب من المسؤول إعادة تعيينها. لا ترسل كلمة المرور هنا."#,
            "Open Profile to change your password. If you forgot it, ask an administrator for a reset.",
            "افتح الملف الشخصي لتغيير كلمة المرور. إذا نسيتها، اطلب من المسؤول إعادة تعيينها.",
        ));
    }
    if telegram
        && matches(
            r#"\b(unlink|disconnect|unpair)\b|الغاء الربط|الغي الربط|فك الربط|افصل الحساب"#,
            &question,
        )
    {
        return Some(lang.text(
            r#"Send /unlink to disconnect this chat from Wartaq. Messages already delivered to Telegram may remain visible."#,
            r#"أرسل /unlink لإلغاء ربط هذه المحادثة بوارتق. قد تبقى الرسائل التي وصلت إلى تيليغرام ظاهرة."#,
        ));
    }
    if matches(
        r#"\b(language|arabic|english)\b|اللغ[ةه]|العربي[ةه]|الانجليزي[ةه]|عربي|انكليزي"#,
        &question,
    ) {
        return Some(guidance(
            r#"Send /language or use the language button to switch between Arabic and English."#,
            r#"أرسل /language أو اضغط زر اللغة للتبديل بين العربية والإنجليزية."#,
            "Use the language setting to switch between Arabic and English.",
            "استخدم إعداد اللغة للتبديل بين العربية والإنجليزية.",
        ));
    }
    if telegram && matches(r#"\b(link|connect|linking)\b|ربط|اربط"#, &question) {
        return Some(lang.text(
            r#"Send /linkaccount, open Wartaq, sign in and approve the connection. Copy the eight-digit code and send it in this same private chat within five minutes. Administrators use this browser route."#,
            r#"أرسل /linkaccount وافتح وارتق، ثم سجّل الدخول ووافق على الربط. انسخ الرمز المؤلف من ثمانية أرقام وأرسله في نفس المحادثة الخاصة خلال خمس دقائق. المسؤول يستخدم الربط عبر المتصفح."#,
        ));
    }
    if matches(
        r#"\b(phone|number|sign in|signin|log in|login|start|account)\b|هاتف|رقم|تسجيل الدخول|سجل دخول|ادخل|حساب"#,
        &question,
    ) {
        return Some(guidance(
            r#"Send /sharephone and use Telegram’s Share my phone button. A student with one matching active roster record can open their own attendance; teachers can use their verified sign-in number. If it does not work, ask your teacher to check your number, or use /linkaccount."#,
            r#"أرسل /sharephone واضغط زر مشاركة رقم هاتفي في تيليغرام. الطالب الذي يطابق رقمه سجلاً نشطاً واحداً يمكنه فتح حضوره، والمعلم يستخدم رقم دخوله المؤكد. إذا ما زبطت، اطلب من معلمك التأكد من الرقم أو استخدم /linkaccount."#,
            "Sign in to Wartaq with your verified phone number and password. Ask your teacher or an administrator if you need help with access.",
            "سجّل الدخول إلى وارتق برقم هاتفك المؤكّد وكلمة المرور. اسأل معلمك أو المسؤول إذا احتجت للمساعدة في الدخول.",
        ));
    }
    if matches(
        r#"\b(privacy|private|secure|data|questions|messages)\b|خصوصي|سري|بيانات|اسئلتي|رسائلي"#,
        &question,
    ) {
        return Some(lang.text(
            r#"The assistant uses the text of some questions to choose where to look. Leave out passwords, codes and phone numbers."#,
            r#"يستخدم المساعد نص بعض الأسئلة ليحدد أين يبحث. لا ترسل كلمات المرور أو الرموز أو أرقام الهاتف."#,
        ));
    }
    if matches(
        r#"\b(offline|internet|browser|website)\b|بدون نت|بدون انترنت|اوفلاين|متصفح|الموقع"#,
        &question,
    ) {
        return Some(lang.text(
            r#"Offline attendance and device settings are available on the Wartaq website in your browser. Reconnect to sync pending changes."#,
            r#"الحضور دون إنترنت وإعدادات الجهاز متاحة على موقع وارتق في المتصفح. أعد الاتصال لمزامنة التغييرات المعلّقة."#,
        ));
    }
    if matches(
        r#"\b(export|download|excel|report|reports)\b|تصدير|صدر|تحميل|نزل|اكسل|تقارير|تقرير"#,
        &question,
    ) {
        return Some(guidance(
            r#"Administrators can open /menu → Courses, choose a course and download its Excel reports. The available reports include grades, students and attendance."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتنزيل تقارير Excel، ومنها الدرجات والطلاب والحضور."#,
            "Administrators can open Courses, choose a course and download its Excel reports for grades, students or attendance.",
            "يمكن للمسؤول فتح الدورات واختيار دورة وتنزيل تقارير الدرجات أو الطلاب أو الحضور بصيغة Excel.",
        ));
    }
    if matches(
        r#"\b(enroll|enrol|enrollment|enrolment|membership|members)\b|تسجيل الطلاب|تسجيل طالب|انتساب|عضويه|ضم طالب"#,
        &question,
    ) {
        return Some(guidance(
            r#"An administrator can open /menu → Courses, choose a course and manage its members there. Course levels are captured from the current student level when first enrolled."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وإدارة الطلاب المنتسبين. يُحفظ مستوى الطالب الحالي في الدورة عند تسجيله أول مرة."#,
            "Administrators can manage members on the course’s Membership page. First enrollment starts with the student’s current roster level.",
            "يمكن للمسؤول إدارة الطلاب في صفحة الانتساب للدورة. يبدأ التسجيل الأول بمستوى الطالب الحالي في السجل.",
        ));
    }
    if matches(
        r#"\b(grade|grades|score|scores|exam|marks)\b|علامه|علامات|درجه|درجات|امتحان"#,
        &question,
    ) {
        return Some(guidance(
            r#"An administrator can open /menu → Courses, choose a course and record grades for its students there."#,
            r#"يمكن للمسؤول فتح /menu ثم الدورات واختيار الدورة وتسجيل علامات طلابها هناك."#,
            "Administrators can open a course and record scores on its Grades page.",
            "يمكن للمسؤول فتح الدورة وتسجيل العلامات في صفحة الدرجات.",
        ));
    }
    if matches(
        r#"\b(note|notes|correction|correct|mistake|history)\b|ملاحظه|ملاحظات|تصحيح|صحح|خطا|السجل"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu → Students, find the student and open their profile. There you can add a tagged note or review history and correct an entry."#,
            r#"افتح /menu ثم الطلاب، وابحث عن الطالب وافتح ملفه. هناك يمكنك إضافة ملاحظة مع وسوم، أو مراجعة السجل وتصحيح إدخال."#,
            "Open Students and select the student to add a tagged note or review and correct a history entry.",
            "افتح الطلاب واختر الطالب لإضافة ملاحظة مع وسوم أو لمراجعة إدخال في السجل وتصحيحه.",
        ));
    }
    if matches(
        r#"\b(attendance|present|absent|absence)\b|حضور|غياب|حاضر|غائب"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu, choose Take attendance and a course. Send a name and tap the match to save Present. Use Absent, Excused or Clear to correct it. Use Change date or Cancel when needed. Students can open My attendance to see their own record."#,
            r#"افتح /menu واختر تسجيل الحضور والدورة. أرسل اسماً واضغط النتيجة لحفظ حاضر. استخدم غائب أو معذور أو مسح للتصحيح. استخدم تغيير التاريخ أو إلغاء عند الحاجة. يستطيع الطالب فتح حضوري لرؤية سجله."#,
            "Staff can open Attendance and choose the course and date. Students can open My attendance to see their own record.",
            "يمكن للمعلم أو المسؤول فتح الحضور واختيار الدورة والتاريخ. يستطيع الطالب فتح حضوري لرؤية سجله.",
        ));
    }
    if matches(
        r#"\b(menu|help|wartaq)\b|القائم[ةه]|وارتق|مساعده"#,
        &question,
    ) {
        return Some(guidance(
            r#"Open /menu to choose a task. Ask me how to sign in, take attendance, use courses or find a feature. Use /cancel to leave an active workflow first."#,
            r#"افتح /menu واختر المهمة. فيك تسألني كيف تسجّل الدخول أو تسجّل الحضور أو تستخدم الدورات. استخدم /cancel للخروج من أي خطوة مفتوحة أولاً."#,
            "Ask me how to take attendance, use courses or find a Wartaq feature.",
            "اسألني كيف تسجّل الحضور أو تستخدم الدورات أو تصل إلى ميزة في وارتق.",
        ));
    }
    None
}
