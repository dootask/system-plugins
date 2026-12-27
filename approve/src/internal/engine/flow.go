package engine

import (
	"fmt"
	"slices"

	"dootask-approve/internal/form"
	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
)

// LeaderResolver resolves all manager user IDs at the given upward level (1 = direct manager).
type LeaderResolver func(level int) []int64

// RoleResolver resolves all user IDs belonging to the given role IDs.
type RoleResolver func(roleIDs []int64) []int64

// ExpandContext holds inputs needed to flatten a FlowNode tree into linear NodeInfo[].
type ExpandContext struct {
	StarterID     int64
	FormData      map[string]any
	ResolveLeader LeaderResolver
	ResolveRole   RoleResolver
}

func jsonEqual(a, b any) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	if fa, okA := toStrictFloat(a); okA {
		if fb, okB := toStrictFloat(b); okB {
			return fa == fb
		}
		return false
	}
	return a == b
}

func toStrictFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	default:
		return 0, false
	}
}

func evalCondition(cond model.Condition, formData map[string]any) bool {
	var actual any
	if formData != nil {
		actual = formData[cond.Field]
	}
	switch cond.Op {
	case "eq":
		return jsonEqual(actual, cond.Value)
	case "ne":
		return !jsonEqual(actual, cond.Value)
	case "gt":
		a, okA := form.ToFloat64(actual)
		b, okB := form.ToFloat64(cond.Value)
		return okA && okB && a > b
	case "gte":
		a, okA := form.ToFloat64(actual)
		b, okB := form.ToFloat64(cond.Value)
		return okA && okB && a >= b
	case "lt":
		a, okA := form.ToFloat64(actual)
		b, okB := form.ToFloat64(cond.Value)
		return okA && okB && a < b
	case "lte":
		a, okA := form.ToFloat64(actual)
		b, okB := form.ToFloat64(cond.Value)
		return okA && okB && a <= b
	case "in":
		arr, ok := cond.Value.([]any)
		if !ok {
			return false
		}
		for _, item := range arr {
			if jsonEqual(actual, item) {
				return true
			}
		}
		return false
	case "contains":
		arr, ok := actual.([]any)
		if !ok {
			return false
		}
		for _, item := range arr {
			if jsonEqual(item, cond.Value) {
				return true
			}
		}
		return false
	default:
		return false
	}
}

func pickBranch(branches []model.ConditionBranch, formData map[string]any) *model.ConditionBranch {
	for i := range branches {
		b := &branches[i]
		matched := true
		for _, c := range b.Conditions {
			if !evalCondition(c, formData) {
				matched = false
				break
			}
		}
		if matched {
			return b
		}
	}
	return nil
}

func uniqIDs(ids []int64) []int64 {
	if len(ids) == 0 {
		return []int64{}
	}
	seen := make(map[int64]struct{}, len(ids))
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	return out
}

func expandActor(node *model.FlowNode, ctx ExpandContext) []model.NodeInfo {
	isNotifier := node.Type == "notifier"
	approveMode := node.ApproveMode
	if approveMode == "" {
		approveMode = "or"
	}
	settype := node.SetType
	if settype == "" {
		settype = "specific"
	}

	if settype == "leader" && !isNotifier {
		maxLevel := 1
		if node.DirectorLevel != nil && *node.DirectorLevel > 0 {
			maxLevel = *node.DirectorLevel
		}
		out := make([]model.NodeInfo, 0, maxLevel)
		for i := 0; i < maxLevel; i++ {
			var ids []int64
			if ctx.ResolveLeader != nil {
				ids = uniqIDs(ctx.ResolveLeader(i + 1))
			}
			if len(ids) == 0 {
				continue
			}
			nid := node.NodeID
			if maxLevel > 1 {
				nid = fmt.Sprintf("%s-%d", node.NodeID, i+1)
			}
			out = append(out, model.NodeInfo{
				NodeID:      nid,
				Type:        "approver",
				ApproveMode: approveMode,
				SetType:     settype,
				ApproverIDs: ids,
				MemberCount: len(ids),
				IsSystem:    false,
				Name:        node.Name,
				DueHours:    node.DueHours,
			})
		}
		return out
	}

	var ids []int64
	switch settype {
	case "initiator":
		ids = []int64{ctx.StarterID}
	case "role":
		if ctx.ResolveRole != nil {
			ids = ctx.ResolveRole(node.RoleIDs)
		}
	default:
		ids = node.UserIDs
	}
	ids = uniqIDs(ids)

	ni := model.NodeInfo{
		NodeID:      node.NodeID,
		Type:        "approver",
		ApproveMode: approveMode,
		SetType:     settype,
		ApproverIDs: ids,
		MemberCount: len(ids),
		IsSystem:    isNotifier,
		Name:        node.Name,
		DueHours:    node.DueHours,
	}
	if isNotifier {
		ni.Type = "notifier"
		ni.ApproveMode = ""
	}
	return []model.NodeInfo{ni}
}

// CollectRoleIDs walks a FlowNode tree and returns all unique role IDs referenced by settype="role".
func CollectRoleIDs(root *model.FlowNode) []int64 {
	seen := make(map[int64]struct{})
	out := make([]int64, 0)
	var walk func(n *model.FlowNode)
	walk = func(n *model.FlowNode) {
		if n == nil {
			return
		}
		if n.SetType == "role" {
			for _, rid := range n.RoleIDs {
				if _, ok := seen[rid]; !ok {
					seen[rid] = struct{}{}
					out = append(out, rid)
				}
			}
		}
		for i := range n.ConditionNodes {
			walk(n.ConditionNodes[i].ChildNode)
		}
		walk(n.ChildNode)
	}
	walk(root)
	return out
}

// ValidateFlowTree validates a flow tree's structural integrity before saving.
func ValidateFlowTree(root *model.FlowNode, t i18n.TFunc) string {
	if root == nil {
		return t("engine.flow.invalid")
	}
	if root.Type != "start" {
		return t("engine.flow.rootMustStart")
	}
	approverCount := 0

	var checkNode func(node *model.FlowNode) string
	checkNode = func(node *model.FlowNode) string {
		if node == nil {
			return ""
		}
		if node.Type == "approver" || node.Type == "notifier" {
			settype := node.SetType
			if settype == "" {
				settype = "specific"
			}
			name := node.Name
			if name == "" {
				name = node.NodeID
			}
			if (node.Type == "notifier" || settype == "specific" || settype == "selfSelect") && len(node.UserIDs) == 0 {
				if node.Type == "notifier" {
					return t("engine.flow.noNotifier", i18n.Params{"name": name})
				}
				return t("engine.flow.noApprover", i18n.Params{"name": name})
			}
			if settype == "role" && len(node.RoleIDs) == 0 {
				return t("engine.flow.noRole", i18n.Params{"name": name})
			}
			if settype == "leader" && node.DirectorLevel != nil && *node.DirectorLevel < 1 {
				return t("engine.flow.badLeaderLevel", i18n.Params{"name": name})
			}
			if node.Type == "approver" {
				approverCount++
			}
		}
		if node.Type == "route" {
			branches := node.ConditionNodes
			if len(branches) < 2 {
				return t("engine.flow.routeMinBranches")
			}
			hasDefault := slices.ContainsFunc(branches, func(b model.ConditionBranch) bool {
				return len(b.Conditions) == 0
			})
			if !hasDefault {
				return t("engine.flow.routeNeedDefault")
			}
			for i := range branches {
				if e := checkNode(branches[i].ChildNode); e != "" {
					return e
				}
			}
		}
		return checkNode(node.ChildNode)
	}

	if e := checkNode(root.ChildNode); e != "" {
		return e
	}
	if approverCount == 0 {
		return t("engine.flow.needApprover")
	}
	return ""
}

// ExpandFlow flattens a FlowNode tree into a linear NodeInfo[], evaluating route branches against formData.
func ExpandFlow(root *model.FlowNode, ctx ExpandContext) ([]model.NodeInfo, error) {
	if root == nil {
		return nil, NewError("engine.flow.invalid")
	}
	seq := make([]model.NodeInfo, 0, 8)
	startID := "start"
	startName := ""
	if root.Type == "start" {
		if root.NodeID != "" {
			startID = root.NodeID
		}
		startName = root.Name
	}
	seq = append(seq, model.NodeInfo{
		NodeID:      startID,
		Type:        "start",
		ApproverIDs: []int64{ctx.StarterID},
		MemberCount: 1,
		IsSystem:    true,
		Name:        startName,
	})

	var start *model.FlowNode
	if root.Type == "start" {
		start = root.ChildNode
	} else {
		start = root
	}

	// Recursively walk childNode chains so post-route merged nodes (route.ChildNode)
	// are preserved even across nested conditional routes.
	var walk func(node *model.FlowNode) error
	walk = func(node *model.FlowNode) error {
		for cur := node; cur != nil; cur = cur.ChildNode {
			if cur.Type == "route" {
				hit := pickBranch(cur.ConditionNodes, ctx.FormData)
				if hit == nil {
					return NewError("engine.flow.noMatchBranch", i18n.Params{"nodeId": cur.NodeID})
				}
				if err := walk(hit.ChildNode); err != nil {
					return err
				}
				continue
			}
			if cur.Type == "approver" || cur.Type == "notifier" {
				seq = append(seq, expandActor(cur, ctx)...)
			}
		}
		return nil
	}

	if err := walk(start); err != nil {
		return nil, err
	}
	return seq, nil
}
