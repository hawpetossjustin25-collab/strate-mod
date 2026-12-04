"""Lil Puppa's release workflow: tests before keys, keys never where the code writes to the repository."""
from __future__ import annotations

from pathlib import Path

import yaml

from rsi import config

ROOT = Path(__file__).resolve().parents[2]


def _workflow(name):
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / name).read_text())
    return wf, (wf[True] if True in wf else wf["on"])


def test_the_release_only_runs_when_started_and_the_writing_job_runs_no_code():
    wf, on = _workflow("lilpuppa-release.yml")
    assert list(on) == ["workflow_dispatch"] and wf["permissions"] == {"contents": "read"}
    assert wf["concurrency"]["cancel-in-progress"] is False
    package, publish = wf["jobs"]["package"], wf["jobs"]["publish"]
    assert package["permissions"] == {"contents": "read"}
    assert publish["permissions"] == {"contents": "write"} and publish["needs"] == "package"
    assert "needs.package.outputs.skip == 'false'" in publish["if"]
    dumped = yaml.safe_dump(publish)
    assert "checkout" not in dumped and "npm" not in dumped and "node" not in dumped and "secrets." not in dumped


def test_the_suite_runs_without_keys_before_the_build_gets_them():
    wf, _ = _workflow("lilpuppa-release.yml")
    steps = wf["jobs"]["package"]["steps"]
    names = [s.get("name") for s in steps]
    test, build = names.index("Full test suite, with no secrets"), names.index("Build the web update")
    assert test < build and steps[test]["run"] == "npm run check" and "env" not in steps[test]
    assert all("secrets." not in yaml.safe_dump(s) for s in steps[:build])
    env = steps[build]["env"]
    assert env["VITE_TOMTOM_KEY"] == "${{ secrets.TOMTOM_API_KEY }}"
    assert env["VITE_GEMINI_KEY"] == "${{ secrets.LILPUPPA_GEMINI_KEY }}" and env["ALLOW_WEB_ONLY"] == "1"
    assert "npm run release:files" in steps[build]["run"]
    assert steps[0]["with"]["persist-credentials"] is False


def test_a_released_commit_is_skipped_and_the_new_version_is_one_patch_up():
    wf, _ = _workflow("lilpuppa-release.yml")
    pick = next(s for s in wf["jobs"]["package"]["steps"] if s.get("id") == "version")["run"]
    assert 'git rev-list -n1 "$last"' in pick and "skip=true" in pick
    assert "sort -V | tail -1" in pick and "$3 + 1" in pick


def test_publishing_checks_the_files_and_keeps_the_phone_link_working():
    wf, _ = _workflow("lilpuppa-release.yml")
    run = wf["jobs"]["publish"]["steps"][-1]["run"]
    assert "sha256sum web.zip" in run and ".web.sha256" in run and ".web.url" in run
    assert "--pattern strate-mod.apk" in run
    assert 'gh release create "v$VERSION" web.zip update.json strate-mod.apk' in run and '--target "$COMMIT"' in run


def test_the_rsi_tests_lil_puppa_with_its_own_suite_and_guards_the_release_files():
    cfg = config.load(ROOT)
    assert cfg.test_command == ["npm", "run", "rsi:check"] and cfg.product == "Lil Puppa"
    import json
    scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
    assert scripts["rsi:check"].startswith("npm ci ") and scripts["rsi:check"].endswith("npm run check")
    assert scripts["check"] == "npm run typecheck && npm test"
    for p in ("package-lock.json", "scripts/release-files.sh", "android/app/src/main/AndroidManifest.xml",
              "tests/places.live.test.ts", ".github/workflows/ci.yml", "rsi/llm.py"):
        assert cfg.is_protected(p), p
    assert not cfg.is_protected("src/core/planner.ts") and not cfg.is_protected("tests/planner.test.ts")
    assert any("rsi/tests" in str(s.get("run")) for s in yaml.safe_load(
        (ROOT / ".github" / "workflows" / "ci.yml").read_text())["jobs"]["rsi"]["steps"])


def test_the_rsi_installs_everything_its_engine_imports():
    reqs = (ROOT / "rsi" / "requirements.txt").read_text().lower()
    for module in ("requests", "pytest", "pyyaml", "tzdata"):
        assert module in reqs, module
