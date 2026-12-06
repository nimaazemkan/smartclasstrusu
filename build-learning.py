#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""سازنده‌ی data/learning.json — مسیر یادگیری ۵ قدمی + مثال + تمرین + گام‌به‌گام + آزمونک + مرور
از content.json (مفاهیم/لغات/تمرین‌های واقعی هر درس) ساخته می‌شود."""
import json, random, re

random.seed(42)
CT = "/home/user/pel-django/data/content.json"
OUT = "/home/user/pel-django/data/learning.json"

ct = json.load(open(CT, encoding="utf-8"))
GRADE_FA = {"1": "اول", "2": "دوم", "3": "سوم", "4": "چهارم", "5": "پنجم", "6": "ششم"}

def lessons_of(s):
    ls = s.get("lessons") or {}
    return ls if isinstance(ls, dict) else {str(i): l for i, l in enumerate(ls)}

def first_sentence(txt, limit=220):
    if not txt: return ""
    t = re.split(r"\n|📝", txt)[0].strip()
    t = re.sub(r"\s+", " ", t)
    return (t[:limit] + "…") if len(t) > limit else t

def trim(s, n=160):
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return (s[:n] + "…") if len(s) > n else s

out = {}
n_lesson = n_ex = n_q = 0

for s in ct:
    sid = s["id"]
    m = re.match(r"([a-z]+)(\d)", sid)
    subj_name = s.get("name", "")
    grade_fa = GRADE_FA.get(m.group(2) if m else "", "")
    subj_goals = [trim(g, 90) for g in (s.get("goals") or [])][:3]
    for nkey, L in sorted(lessons_of(s).items(), key=lambda kv: int(kv[0]) if str(kv[0]).isdigit() else 0):
        if not isinstance(L, dict): continue
        lid = L.get("id") or (sid + "-l" + str(int(nkey) + 1))
        title = L.get("title") or ("درس " + str(int(nkey) + 1))
        content = L.get("content") or ""
        concepts = L.get("concepts") or []
        vocab = L.get("vocabulary") or []
        opp = L.get("opposites") or []
        fam = L.get("wordFamilies") or []
        spell = L.get("spelling") or []
        exq = ((L.get("exercise") or {}).get("questions")) or []
        wss = L.get("worksheets") or []

        # ---------- ۱) هدف یادگیری ----------
        goal = []
        for c in concepts[:2]:
            goal.append("مفهوم «" + trim(c.get("title", ""), 60) + "」 را خوب بفهمی")
        if vocab:
            goal.append("واژه‌های کلیدی درس (" + "، ".join(trim(v.get("word", ""), 14) for v in vocab[:4]) + ") را یاد بگیری")
        if exq:
            goal.append("بتوانی " + str(len(exq)) + " تمرین درس را خودت حل کنی")
        if not goal:
            goal.append("متن درس را بخوانی و مفهوم آن را درک کنی")
        if subj_goals:
            goal.append("گامی در راه هدف‌های " + subj_name + " برداری: " + subj_goals[0])
        goal = goal[:5]

        # ---------- ۲) درسنامه ----------
        darsname = [{"t": trim(c.get("title", ""), 90), "p": trim(c.get("explanation", ""), 280)} for c in concepts[:6]]
        story = first_sentence(content, 300)

        # ---------- ۳) مثال‌های حل‌شده ----------
        examples = []
        for v in vocab[:3]:
            w, mean = v.get("word", ""), v.get("meaning", "")
            if not w: continue
            examples.append({
                "q": "کاربرد واژه‌ی «" + w + "」 را در جمله نشان بده.",
                "steps": [
                    "نخست معنی واژه را پیدا کن: «" + w + "» یعنی " + trim(mean, 90) + ".",
                    "حالا در متن درس دنبال این واژه بگرد و ببین در چه جمله‌ای به کار رفته است.",
                    "خودت یک جمله‌ی تازه با این واژه بنویس.",
                ],
                "answer": "«" + w + "» یعنی " + trim(mean, 90) + " — مثال: «" + trim(v.get("example") or (w + " در متن درس آمده است."), 90) + "»",
            })
        for o in opp[:2]:
            w = o.get("word", "")
            if not w: continue
            examples.append({
                "q": "ضدّ واژه‌ی «" + w + "」 چیست؟",
                "steps": ["به معنی «" + w + "» فکر کن.", "حالا برعکس آن را به یاد بیاور."],
                "answer": "ضدّ «" + w + "» = " + trim(o.get("opposite", ""), 60),
            })
        for f in fam[:2]:
            w = f.get("word", "")
            fams = f.get("family") or []
            if not w: continue
            examples.append({
                "q": "سه واژه از خانواده‌ی «" + w + "」 بنویس.",
                "steps": ["ریشه‌ی واژه را پیدا کن.", "با افزودن پیشوند/پسوند، واژه‌های تازه بساز."],
                "answer": "خانواده‌ی «" + w + "»: " + "، ".join(trim(x, 20) for x in fams[:5]),
            })
        if not examples and concepts:
            c = concepts[0]
            examples.append({
                "q": "مفهوم «" + trim(c.get("title", ""), 70) + "」 را با یک مثال توضیح بده.",
                "steps": ["تعریف مفهوم را به یاد بیاور.", "یک نمونه از متن درس یا زندگی روزمره پیدا کن."],
                "answer": trim(c.get("explanation", ""), 220),
            })
        examples = examples[:5]

        # ---------- ۴) تمرین تعاملی ----------
        practice = []
        for q in exq:
            t = q.get("type", "mcq")
            lvl = 1 if t == "mcq" else 2
            item = {
                "level": lvl,
                "type": "mcq" if (t == "mcq" and q.get("options")) else "open",
                "q": trim(q.get("prompt", ""), 160),
                "hints": ["یک بار دیگر بخش‌های مهم متن درس را با دقت بخوان.",
                          (trim(concepts[0].get("explanation", ""), 110) if concepts else "به کلمه‌های کلیدیِ خودِ سؤال توجه کن.")],
                "answer": trim(q.get("answer", ""), 120),
                "explain": (trim(concepts[0].get("title", ""), 90) if concepts else "پاسخ را می‌توانی از متن درس پیدا کنی."),
            }
            if item["type"] == "mcq":
                item["options"] = [trim(o, 70) for o in q.get("options", [])][:4]
            practice.append(item)
        # تمرین لغتی
        pool = [v for v in vocab if v.get("word") and v.get("meaning")]
        for v in pool[:4]:
            if len(practice) >= 6: break
            right = trim(v["meaning"], 70)
            wrongs = [trim(x["meaning"], 70) for x in random.sample(pool, min(len(pool), 4)) if x is not v][:3]
            while len(wrongs) < 3:
                wrongs.append(["گزینه‌ی نادرست", "معنی دیگری از درس", "هیچ‌کدام"][len(wrongs) % 3])
            opts = wrongs[:3] + [right]
            random.shuffle(opts)
            practice.append({
                "level": 1, "type": "mcq",
                "q": "معنی واژه‌ی «" + v["word"] + "」 کدام است؟",
                "options": opts,
                "hints": ["این واژه در متن درس آمده است؛ یک بار دیگر متن را مرور کن.",
                          "معنی آن نزدیک به مفهوم درس است."],
                "answer": right,
                "explain": "«" + v["word"] + "» یعنی " + right,
            })
        for o in opp[:2]:
            if len(practice) >= 6: break
            practice.append({
                "level": 2, "type": "open",
                "q": "ضدّ واژه‌ی «" + o.get("word", "") + "」 را بنویس.",
                "hints": ["به معنی واژه فکر کن و برعکسش را بنویس.", "این واژه را در متن درس پیدا کن."],
                "answer": trim(o.get("opposite", ""), 60),
                "explain": "ضدّها را همیشه با هم یاد بگیر تا بهتر در خاطرت بماند.",
            })
        if not practice:
            practice.append({
                "level": 1, "type": "open",
                "q": "مهم‌ترین نکته‌ای که از این درس یاد گرفتی را بنویس.",
                "hints": ["به عنوان درس و مفهوم‌های آن نگاه کن.", "خلاصه‌ی درس را یک بار دیگر بخوان."],
                "answer": (trim(concepts[0].get("explanation", ""), 160) if concepts else first_sentence(content, 160)),
                "explain": "پاسخ باز است؛ خودت را صادقانه ارزیابی کن.",
            })

        # ---------- ۵) گام‌به‌گام حل تمرین‌ها ----------
        solve = []
        for q in exq[:3]:
            solve.append({
                "q": trim(q.get("prompt", ""), 160),
                "steps": [
                    "سؤال را با دقت بخوان و کلمه‌ی کلیدی‌اش را پیدا کن.",
                    ("نکته‌ی کلیدی: " + trim(concepts[0].get("explanation", ""), 130)) if concepts else "در متن درس دنبال پاسخ بگرد.",
                    "پاسخ را کامل بنویس و یک بار بازبینی کن.",
                ],
                "answer": trim(q.get("answer", ""), 130),
            })
        if not solve and examples:
            solve = [{"q": ex["q"], "steps": ex["steps"], "answer": ex["answer"]} for ex in examples[:2]]

        # ---------- ۶) جمع‌بندی ----------
        summary = []
        for c in concepts[:3]:
            summary.append("✅ " + trim(c.get("title", ""), 80))
        if vocab:
            summary.append("✅ واژه‌های مهم: " + "، ".join(trim(v.get("word", ""), 16) for v in vocab[:6]))
        summary.append("✅ حالا می‌توانی تمرین‌ها و آزمونک درس را حل کنی!")

        # ---------- ۷) آزمونک ----------
        quiz = []
        for q in exq:
            if len(quiz) >= 5: break
            if q.get("type") == "mcq" and q.get("options"):
                opts = [trim(o, 70) for o in q["options"]][:4]
                ans = trim(q.get("answer", ""), 70)
                if ans in opts:
                    quiz.append({"q": trim(q.get("prompt", ""), 150), "options": opts, "correct": opts.index(ans),
                                 "explain": "پاسخ درست: " + ans})
        for v in pool:
            if len(quiz) >= 5: break
            right = trim(v["meaning"], 70)
            wrongs = [trim(x["meaning"], 70) for x in random.sample(pool, min(len(pool), 4)) if x is not v][:3]
            while len(wrongs) < 3:
                wrongs.append(["گزینه‌ی نادرست", "معنی دیگری از درس", "هیچ‌کدام"][len(wrongs) % 3])
            opts = wrongs[:3] + [right]
            random.shuffle(opts)
            if any(x["q"] == "معنی واژه‌ی «" + v["word"] + "」 کدام است؟" for x in quiz): continue
            quiz.append({"q": "معنی واژه‌ی «" + v["word"] + "」 کدام است؟", "options": opts,
                         "correct": opts.index(right), "explain": "«" + v["word"] + "» یعنی " + right})
        for q in exq:
            if len(quiz) >= 5: break
            if q.get("type") == "short_answer":
                quiz.append({"q": trim(q.get("prompt", ""), 150), "open": True, "explain": trim(q.get("answer", ""), 120)})
        if not quiz:
            quiz.append({"q": "مهم‌ترین مفهوم این درس کدام بود؟", "open": True,
                         "explain": (trim(concepts[0].get("title", ""), 90) if concepts else first_sentence(content, 100))})

        # ---------- کارت‌های مرور ----------
        cards = []
        for v in vocab[:6]:
            cards.append({"f": v.get("word", ""), "b": trim(v.get("meaning", ""), 90)})
        for o in opp[:3]:
            cards.append({"f": "ضدّ «" + o.get("word", "") + "»", "b": trim(o.get("opposite", ""), 60)})
        for sp in spell[:3]:
            cards.append({"f": "املای این عبارت را بنویس", "b": trim(sp, 70)})
        if not cards and concepts:
            for c in concepts[:3]:
                cards.append({"f": trim(c.get("title", ""), 70), "b": trim(c.get("explanation", ""), 120)})

        out[lid] = {
            "sid": sid, "n": int(nkey) + 1 if str(nkey).isdigit() else 1,
            "title": trim(title, 110), "subject": subj_name, "grade": grade_fa,
            "goal": goal, "darsname": darsname, "story": story,
            "examples": examples, "practice": practice, "solve": solve,
            "summary": summary, "quiz": quiz, "cards": cards[:10],
            "ws": [{"t": trim(w.get("title", ""), 90), "d": trim(w.get("description", "") or w.get("topic", ""), 220)} for w in wss[:2]],
        }
        n_lesson += 1; n_ex += len(examples); n_q += len(practice) + len(quiz)

json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
import os
print("✅ learning.json:", n_lesson, "درس |", n_ex, "مثال |", n_q, "سؤال/آزمونک | حجم:", os.path.getsize(OUT), "byte")
