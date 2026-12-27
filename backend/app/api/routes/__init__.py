from fastapi import APIRouter, Depends

from app.api.routes.access_grants import router as access_grants_router
from app.api.routes.approvals import router as approvals_router
from app.api.routes.chat import router as chat_router
from app.api.routes.runs import router as runs_router
from app.api.routes.conversations import router as conversations_router
from app.api.routes.connectors import router as connectors_router
from app.api.routes.diagnostics import router as diagnostics_router
from app.api.routes.events import router as events_router
from app.api.routes.files import router as files_router
from app.api.routes.file_mutations import router as file_mutations_router
from app.api.routes.git_changes import router as git_changes_router
from app.api.routes.memories import router as memories_router
from app.api.routes.observability import router as observability_router
from app.api.routes.openai_account import router as openai_account_router
from app.api.routes.privacy import router as privacy_router
from app.api.routes.playbooks import router as playbooks_router
from app.api.routes.sandbox import router as sandbox_router
from app.api.routes.screen import router as screen_router
from app.api.routes.settings import router as settings_router
from app.api.routes.skills import router as skills_router
from app.api.routes.mcp_credentials import router as mcp_credentials_router
from app.api.routes.scheduled_tasks import router as scheduled_tasks_router
from app.api.routes.speech_to_text import router as speech_to_text_router
from app.api.routes.storage import router as storage_router
from app.api.routes.uploads import router as uploads_router
from app.security.control_plane import require_control_session

router = APIRouter(dependencies=[Depends(require_control_session)])
router.include_router(chat_router)
router.include_router(runs_router)
router.include_router(events_router)
router.include_router(conversations_router)
router.include_router(connectors_router)
router.include_router(access_grants_router)
router.include_router(settings_router)
router.include_router(skills_router)
router.include_router(mcp_credentials_router)
router.include_router(memories_router)
router.include_router(approvals_router)
router.include_router(diagnostics_router)
router.include_router(observability_router)
router.include_router(openai_account_router)
router.include_router(privacy_router)
router.include_router(playbooks_router)
router.include_router(sandbox_router)
router.include_router(files_router)
router.include_router(file_mutations_router)
router.include_router(git_changes_router)
router.include_router(screen_router)
router.include_router(uploads_router)
router.include_router(speech_to_text_router)
router.include_router(storage_router)
router.include_router(scheduled_tasks_router)
