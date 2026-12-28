import uuid

from server.tests.test_api import environment, login
from server.tests.test_mcp import remote, call, connect, rpc


def goal_body(title="读完三本书", deadline="2027-01-31", status="active", ended_at=None, created="2026-12-27T00:00:00.000Z"):
    return {"title": title, "deadline": deadline, "status": status, "endedAt": ended_at, "createdAt": created}


def goal_mutation(entity_id, revision=0, deleted=False, goal=None, mutation_id=None):
    return {"mutationId": mutation_id or str(uuid.uuid4()), "entityKind": "goal", "entityId": entity_id, "baseRevision": revision, "deleted": deleted, **({"goal": goal} if goal is not None else {})}


def review_mutation(entity_id, goal_id, content="完成第一章", date="2026-12-27", revision=0, deleted=False, mutation_id=None):
    return {"mutationId": mutation_id or str(uuid.uuid4()), "entityKind": "review", "entityId": entity_id, "baseRevision": revision, "deleted": deleted, **({} if deleted else {"review": {"goalId": goal_id, "date": date, "content": content, "createdAt": "2026-12-27T00:00:00.000Z"}})}


def test_goal_and_review_sync_idempotency_versions_and_pull(environment):
    client, database = environment
    headers = login(client)
    goal_id = "goal-reading"
    created = goal_mutation(goal_id, goal=goal_body(), mutation_id="goal-create-1")
    first = client.post("/v1/goals/sync/push", headers=headers, json=created)
    assert first.status_code == 200, first.text
    current = first.json()["current"]
    assert current["kind"] == "goal" and current["revision"] == 1 and current["goal"]["title"] == "读完三本书"
    assert client.post("/v1/goals/sync/push", headers=headers, json=created).json() == first.json()
    reused = {**created, "goal": goal_body(title="另一个目标")}
    assert client.post("/v1/goals/sync/push", headers=headers, json=reused).status_code == 409
    updated = client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation(goal_id, revision=1, goal=goal_body(title="读完六本书")))
    assert updated.status_code == 200 and updated.json()["current"]["goal"]["title"] == "读完六本书"
    stale = client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation(goal_id, revision=1, goal=goal_body(title="旧版本")))
    assert stale.status_code == 409 and stale.json()["current"]["goal"]["title"] == "读完六本书"
    review = client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-one", goal_id, mutation_id="review-create-1"))
    assert review.status_code == 200, review.text
    assert review.json()["current"]["review"]["goalId"] == goal_id
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-one", goal_id, mutation_id="review-create-1")).json() == review.json()
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-one", goal_id, content="第二章也读完", date="2026-12-27", revision=1)).status_code == 200
    assert client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation("goal-second", goal=goal_body(title="第二个目标"))).status_code == 200
    page = client.get("/v1/goals/sync/pull?after=0&limit=50", headers=headers).json()
    assert [item["kind"] for item in page["changes"]] == ["goal", "review", "goal"]
    assert [item["goal"]["title"] for item in page["changes"] if item["kind"] == "goal"] == ["读完六本书", "第二个目标"]
    assert [item["sequence"] for item in page["changes"]] == sorted(item["sequence"] for item in page["changes"])
    assert page["hasMore"] is False and page["cursor"] == 5
    second = client.get(f"/v1/goals/sync/pull?after={page['cursor']}", headers=headers).json()
    assert second == {"changes": [], "cursor": page["cursor"], "hasMore": False}
    paged = client.get("/v1/goals/sync/pull?after=0&limit=2", headers=headers).json()
    assert paged["hasMore"] is True and [item["id"] for item in paged["changes"]] == ["goal-reading", "review-one"]
    rest = client.get(f"/v1/goals/sync/pull?after={paged['cursor']}&limit=50", headers=headers).json()
    assert [item["id"] for item in rest["changes"]] == ["goal-second"] and rest["hasMore"] is False
    assert client.get("/v1/goals/sync/pull?after=999999", headers=headers).status_code == 409

def test_goal_validation_review_rules_and_parent_deletion(environment):
    client, database = environment
    headers = login(client)
    for bad in [goal_body(title=""), goal_body(title="字" * 41), goal_body(deadline="2027-02-30"), goal_body(status="completed"), goal_body(status="completed", ended_at=None)]:
        response = client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation("goal-bad", goal=bad))
        assert response.status_code == 422, bad
    assert client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation("goal-ok", goal=goal_body())).status_code == 200
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-bad", "goal-ok", content="字" * 1001)).status_code == 422
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-ok", "goal-ok", date="2026-12-27")).status_code == 200
    changed = review_mutation("review-ok", "goal-ok", date="2026-12-28", revision=1)
    assert client.post("/v1/goals/sync/push", headers=headers, json=changed).status_code == 422
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-missing", "goal-missing")).status_code == 409
    completed = goal_body(status="completed", ended_at="2026-12-28T00:00:00.000Z")
    response = client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation("goal-ok", revision=1, goal=completed))
    assert response.status_code == 200 and response.json()["current"]["goal"]["endedAt"] == "2026-12-28T00:00:00.000Z"
    assert client.post("/v1/goals/sync/push", headers=headers, json=goal_mutation("goal-ok", revision=2, deleted=True)).status_code == 200
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-ok", "goal-ok", content="删除后不能再改", revision=1)).status_code == 409
    assert client.post("/v1/goals/sync/push", headers=headers, json=review_mutation("review-new", "goal-ok")).status_code == 409
    changes = client.get("/v1/goals/sync/pull?after=0&limit=50", headers=headers).json()["changes"]
    assert [item["kind"] for item in changes] == ["goal", "review"]
    assert changes[0]["deleted"] is True and changes[0]["goal"] is None and changes[0]["revision"] == 3
    assert changes[1]["deleted"] is True and changes[1]["review"] is None and changes[1]["revision"] == 2


def test_goals_are_isolated_between_accounts_and_available_to_mcp(remote):
    client, database, app = remote
    alice, alice_access, unused = connect(client, "alice")
    bob, bob_access, other = connect(client, "bob")
    assert client.post("/v1/goals/sync/push", headers=alice, json=goal_mutation("goal-alice", goal=goal_body(title="Alice 的目标"))).status_code == 200
    assert client.post("/v1/goals/sync/push", headers=alice, json=review_mutation("review-alice", "goal-alice", content="Alice 的复盘")).status_code == 200
    assert client.get("/v1/goals/sync/pull", headers=bob).json()["changes"] == []
    listing = call(client, alice_access, "list_goals", {"status": "all", "limit": 20, "cursor": None})
    assert listing["goals"][0]["id"] == "goal-alice" and listing["goals"][0]["reviewCount"] == 1
    detail = call(client, alice_access, "get_goal", {"goal_id": "goal-alice"})
    assert detail["goal"]["title"] == "Alice 的目标" and detail["reviews"][0]["content"] == "Alice 的复盘"
    assert call(client, bob_access, "list_goals", {"status": "all", "limit": 20, "cursor": None})["goals"] == []
    missing = rpc(client, bob_access, "tools/call", {"name": "get_goal", "arguments": {"goal_id": "goal-alice"}})["result"]
    assert missing["isError"] is True
    assert "Alice" not in str(missing)
    assert call(client, alice_access, "list_goals", {"status": "active", "limit": 20, "cursor": None})["goals"][0]["id"] == "goal-alice"
    assert call(client, alice_access, "list_goals", {"status": "ended", "limit": 20, "cursor": None})["goals"] == []
