@echo off
setlocal
title WanGP LLM server
rem Starts WanGP's language-model engine behind an OpenAI-compatible API on 127.0.0.1:7868.
rem StoryForgeAI starts this on its own when Settings selects the WanGP engine; run it by hand to
rem watch the log or to test. Set WAN2GP_PATH if WanGP is not in the default Pinokio location.
rem Extra arguments are passed through, e.g.  Start-WanGP-LLM-Server.cmd --engine qwen38_27b

if not defined WAN2GP_PATH set "WAN2GP_PATH=C:\pinokio\api\wan.git\app"
set "WANGP_PYTHON="
for %%P in (venv env .venv) do (
  if not defined WANGP_PYTHON if exist "%WAN2GP_PATH%\%%P\Scripts\python.exe" set "WANGP_PYTHON=%WAN2GP_PATH%\%%P\Scripts\python.exe"
)
if not defined WANGP_PYTHON (
  echo No virtual-environment Python was found under "%WAN2GP_PATH%".
  echo Set WAN2GP_PATH to the WanGP folder that contains wgp.py.
  pause
  exit /b 1
)

"%WANGP_PYTHON%" -u "%~dp0wangp_llm_server.py" --app "%WAN2GP_PATH%" --quantization gguf_iq4_xs %*
if errorlevel 1 pause
endlocal
