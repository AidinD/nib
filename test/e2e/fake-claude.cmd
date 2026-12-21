@rem A stand-in for claude.exe in the sign-in e2e, pointed at through KEEL_CLAUDE_BIN.
@rem It only forwards to fake-claude.mjs, which keeps its state in FAKE_CLAUDE_STATE:
@rem signed out until its `auth login` runs, so nothing real is signed into or spent.
@node "%~dp0fake-claude.mjs" %*
