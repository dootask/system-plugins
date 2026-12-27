package engine

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"sync"

	"dootask-approve/internal/dootask"
	"dootask-approve/internal/model"
)

// Deps supplies synchronous leader and role resolvers for ExpandFlow.
type Deps struct {
	ResolveLeader LeaderResolver
	ResolveRole   RoleResolver
}

func leadersOf(d dootask.DeptRow) []int64 {
	out := make([]int64, 0, 1+len(d.DeputyUserIDs))
	if d.OwnerUserID != 0 {
		out = append(out, d.OwnerUserID)
	}
	for _, u := range d.DeputyUserIDs {
		if u != 0 {
			out = append(out, u)
		}
	}
	return out
}

// LeaderTiers computes tiered upward department leaders via BFS, matching engine-deps.ts leaderTiers.
func LeaderTiers(byID map[int64]dootask.DeptRow, startDeptIDs []int64, selfID int64) [][]int64 {
	tiers := make([][]int64, 0)
	seen := make(map[int64]bool)
	visited := make(map[int64]bool)

	frontier := make([]int64, 0, len(startDeptIDs))
	frontierSet := make(map[int64]bool, len(startDeptIDs))
	for _, id := range startDeptIDs {
		if !frontierSet[id] {
			frontierSet[id] = true
			frontier = append(frontier, id)
		}
	}

	for guard := 0; len(frontier) > 0 && guard < 32; guard++ {
		levelLeaders := make([]int64, 0)
		next := make([]int64, 0)
		nextSet := make(map[int64]bool)

		for _, did := range frontier {
			if visited[did] {
				continue
			}
			visited[did] = true
			d, ok := byID[did]
			if !ok {
				continue
			}
			leaders := leadersOf(d)
			if slices.Contains(leaders, selfID) {
				if d.ParentID != 0 && !nextSet[d.ParentID] {
					nextSet[d.ParentID] = true
					next = append(next, d.ParentID)
				}
			} else {
				for _, uid := range leaders {
					if uid == selfID || seen[uid] {
						continue
					}
					seen[uid] = true
					levelLeaders = append(levelLeaders, uid)
				}
				if d.ParentID != 0 && !nextSet[d.ParentID] {
					nextSet[d.ParentID] = true
					next = append(next, d.ParentID)
				}
			}
		}
		if len(levelLeaders) > 0 {
			tiers = append(tiers, levelLeaders)
		}
		frontier = next
	}
	return tiers
}

// RoleIDsOfDef parses flow_nodes JSON and returns all role IDs used in settype="role" nodes.
func RoleIDsOfDef(flowNodesJSON string) []int64 {
	if flowNodesJSON == "" {
		return nil
	}
	var root model.FlowNode
	if err := json.Unmarshal([]byte(flowNodesJSON), &root); err != nil {
		return nil
	}
	return CollectRoleIDs(&root)
}

// BuildDeps prefetches user departments and role members from DooTask to build sync resolvers.
func BuildDeps(ctx context.Context, client *dootask.Client, token string, roleIDs []int64, selfID int64) Deps {
	if client == nil || token == "" {
		return Deps{}
	}
	var (
		depts       []dootask.DeptRow
		roleMembers = make(map[int64][]int64)
		rmMu        sync.Mutex
		wg          sync.WaitGroup
	)

	wg.Add(1)
	go func() {
		defer wg.Done()
		depts = client.GetUserDepartments(ctx, token)
	}()

	for _, rid := range roleIDs {
		wg.Add(1)
		go func(roleID int64) {
			defer wg.Done()
			members := client.ResolveRoleMembers(ctx, []string{strconv.FormatInt(roleID, 10)}, token)
			rmMu.Lock()
			roleMembers[roleID] = members
			rmMu.Unlock()
		}(rid)
	}
	wg.Wait()

	byID := make(map[int64]dootask.DeptRow, len(depts))
	startIDs := make([]int64, 0, len(depts))
	for _, d := range depts {
		byID[d.ID] = d
		startIDs = append(startIDs, d.ID)
	}
	tiers := LeaderTiers(byID, startIDs, selfID)

	resolveLeader := func(level int) []int64 {
		idx := level - 1
		if idx < 0 || idx >= len(tiers) {
			return nil
		}
		return tiers[idx]
	}

	resolveRole := func(ids []int64) []int64 {
		seen := make(map[int64]bool)
		out := make([]int64, 0)
		for _, rid := range ids {
			for _, uid := range roleMembers[rid] {
				if !seen[uid] {
					seen[uid] = true
					out = append(out, uid)
				}
			}
		}
		return out
	}

	return Deps{
		ResolveLeader: resolveLeader,
		ResolveRole:   resolveRole,
	}
}
