"""An agent's mention for people (spec 15 §4.3, §4.10): its steps, stopping it, asking it again.

A mention is reached through its thread: whoever can open the thread (an ask: only its asker) reads its steps;
anyone else gets 404, as for a mention that does not exist, and so does a member for whom the thread is veiled
(§4.12). Stopping is for the author of the comment that mentioned the agent, the agent's owner and project
admins (an ask: its asker and the agent's owner); asking again is for whoever may comment on the thread (an ask:
its asker). Agents, CI bot users and share links do neither.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from cosmos.agents import inbox, mentions, steps
from cosmos.agents.service import OPEN_STATUSES
from cosmos.api.deps import CallerDep, DbSession
from cosmos.models import AgentStep, Comment, Mention
from cosmos.projects import Caller

router = APIRouter(tags=["mentions"])


def _mention(db: Session, caller: Caller, mention_id: int, *, lock: bool = False) -> tuple[Mention, Comment]:
    mention = db.get(Mention, mention_id, with_for_update=lock) if 0 < mention_id <= 2**31 - 1 else None
    comment = steps.visible(db, caller, mention) if mention is not None else None
    if mention is None or comment is None:
        raise HTTPException(404, "mention not found")
    return mention, comment


def _state(db: Session, caller: Caller, mention: Mention) -> dict:
    found = mentions.mention_states(db, [mention.comment_id], caller)[mention.comment_id]
    return next(s for s in found if s["id"] == mention.id)


@router.get("/api/mentions/{mention_id}/steps")
def get_steps(mention_id: int, caller: CallerDep, db: DbSession) -> dict:
    """The mention's state and every step of it, in `idx` order."""
    mention, _ = _mention(db, caller, mention_id)
    rows = db.scalars(select(AgentStep).where(AgentStep.mention_id == mention.id).order_by(AgentStep.idx))
    return {"mention": _state(db, caller, mention), "items": [steps.step_json(s) for s in rows]}


@router.post("/api/mentions/{mention_id}/stop")
def stop(mention_id: int, caller: CallerDep, db: DbSession) -> dict:
    """Stop an open mention: `stopped`, by the caller; its running steps stop, and its runner hears of it
    (a `stop` event, and 409 with `status: "stopped"` on its next post)."""
    mention, comment = _mention(db, caller, mention_id, lock=True)
    if mention.status not in OPEN_STATUSES:
        raise HTTPException(409, f"the mention is {mention.status} already")
    if not steps.can_stop(caller, mention, comment, mention.agent):
        raise HTTPException(403, "only who asked, the agent's owner or a project admin can stop it")
    user = caller.user
    assert user is not None
    steps.close(db, mention, "stopped", f"stopped by {user.login}", by=user)
    db.commit()
    return _state(db, caller, mention)


@router.post("/api/mentions/{mention_id}/again", status_code=201)
def again(mention_id: int, caller: CallerDep, db: DbSession) -> dict:
    """Ask the same agent again on the same comment: a new mention (`again_of`), woken as a new one is, the
    loop guards and its open-mention limit applied. 409 while it, or a newer one of the same agent on the
    comment, is open; 422 once the agent is switched off or deleted."""
    mention, comment = _mention(db, caller, mention_id, lock=True)
    agent = mention.agent
    still_open = db.scalar(
        select(Mention.id).where(
            Mention.comment_id == mention.comment_id,
            Mention.agent_id == agent.id,
            Mention.status.in_(OPEN_STATUSES),
        )
    )
    if still_open is not None:
        raise HTTPException(409, f"@{agent.handle} is still working on it; wait for it, or stop it")
    if agent.disabled_at is not None:
        how = "was deleted" if agent.deleted_at is not None else "is switched off"
        raise HTTPException(422, f"@{agent.handle} {how}")
    if not steps.can_again(caller, mention, comment, agent):
        raise HTTPException(403, "only members who may comment here can ask again")
    if (why := inbox.gone(db, mention)) is not None:
        raise HTTPException(404, f"mention not found: {why}")
    # made for whoever asks again and whoever the first mention was for: a question stays its asker's
    behalf = [caller.user, *mentions.users_of(db, mentions.behalf_of(mention))]
    row = mentions.create_mention(db, comment, agent, mention.depth, behalf=behalf, again_of=mention)
    db.commit()
    return _state(db, caller, row)
