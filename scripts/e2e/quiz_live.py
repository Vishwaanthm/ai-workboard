import json, re, pathlib
from playwright.sync_api import sync_playwright
from helpers import *
Q = json.load(open(str(pathlib.Path(__file__).resolve().parent / "quizzes.json"), encoding="utf-8"))
def take(pg, quiz, wrong_count):
    groups = pg.get_by_role("group")
    n = len(quiz["questions"]); assert groups.count() == n, (groups.count(), n)
    for i, q in enumerate(quiz["questions"]):
        idx = q["answerIndex"] if i >= wrong_count else (q["answerIndex"] + 1) % len(q["options"])
        groups.nth(i).get_by_label(q["options"][idx], exact=True).check()
    pg.get_by_role("button", name="Submit answers").click(); pg.wait_for_timeout(800)
    return pg.evaluate("document.querySelector('#result-heading')?.innerText + ' | ' + (document.querySelector('#result-heading')?.nextElementSibling?.innerText||'')")
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={"width":1280,"height":900}).new_page()
    login(pg)
    for quiz in Q[:5]:
        pg.goto("https://www.fdeinaws.com/quiz/" + quiz["id"], wait_until="networkidle"); pg.wait_for_timeout(800)
        meta = pg.evaluate("document.querySelector('[aria-label=\"Quiz details\"]').innerText.split(String.fromCharCode(10)).join(' | ')")
        r1 = take(pg, quiz, 2)                                   # 2 wrong, 3 right = 60%: should fail
        pg.get_by_role("button", name="Retake quiz").click(); pg.wait_for_timeout(500)
        r2 = take(pg, quiz, 0)                                   # all right: should pass
        print(f"{quiz['id']:10} [{meta}]\n   2 wrong  -> {r1[:70]}\n   all right -> {r2[:60]}")
    final = Q[5]
    pg.goto("https://www.fdeinaws.com/quiz/final", wait_until="networkidle"); pg.wait_for_timeout(800)
    print("final unlocked:", pg.get_by_role("button", name="Submit answers").count() == 1)
    r = take(pg, final, 3); print("final, 3 wrong (7/10) ->", r[:75])
    pg.get_by_role("button", name="Retake quiz").click(); pg.wait_for_timeout(500)
    r = take(pg, final, 2); print("final, 2 wrong (8/10) ->", r[:75])
    pg.goto("https://www.fdeinaws.com/dashboard", wait_until="networkidle"); pg.wait_for_timeout(1500)
    t = pg.evaluate("document.querySelector('main').innerText"); i = t.find("Quiz scores"); print("dashboard:", t[i:i+330].replace("\n"," | "))
    b.close()
