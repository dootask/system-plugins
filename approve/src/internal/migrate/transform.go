package migrate

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"

	"dootask-approve/internal/model"
	"dootask-approve/internal/seed"
)

func StateToStatus(state int) string {
	switch state {
	case 2:
		return "approved"
	case 3:
		return "rejected"
	case 4:
		return "withdrawn"
	default:
		return "running"
	}
}

func IsFinishedState(state int, isFinished bool) bool {
	if state == 2 || state == 3 || state == 4 {
		return true
	}
	return isFinished
}

func ParseIDs(csv string) []int64 {
	if strings.TrimSpace(csv) == "" {
		return []int64{}
	}
	parts := strings.Split(csv, ",")
	out := make([]int64, 0, len(parts))
	for _, p := range parts {
		s := strings.TrimSpace(p)
		if s == "" {
			continue
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			out = append(out, n)
		}
	}
	return out
}

func mapSetType(settype int) string {
	switch settype {
	case 2, 3:
		return "leader"
	default:
		return "specific"
	}
}

func mapApproveMode(examineMode int) string {
	if examineMode == 1 {
		return "cosign"
	}
	return "or"
}

type rawTreeNode struct {
	Name                    string         `json:"name"`
	Type                    string         `json:"type"`
	NodeID                  string         `json:"nodeId"`
	ChildNode               *rawTreeNode   `json:"childNode"`
	ConditionNodes          []*rawTreeNode `json:"conditionNodes"`
	SetType                 int            `json:"settype"`
	DirectorLevel           int            `json:"directorLevel"`
	ExamineEndDirectorLevel int            `json:"examineEndDirectorLevel"`
	ExamineMode             int            `json:"examineMode"`
	NodeUserList            []struct {
		Name     string `json:"name"`
		TargetID any    `json:"targetId"`
		Type     int    `json:"type"`
	} `json:"nodeUserList"`
}

func userIDsOf(n *rawTreeNode) []int64 {
	out := make([]int64, 0, len(n.NodeUserList))
	for _, u := range n.NodeUserList {
		switch v := u.TargetID.(type) {
		case float64:
			out = append(out, int64(v))
		case string:
			if id, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64); err == nil {
				out = append(out, id)
			}
		}
	}
	return out
}

func convertTreeNode(node *rawTreeNode) *model.FlowNode {
	if node == nil || node.Type == "" {
		return nil
	}
	switch node.Type {
	case "start":
		nid := node.NodeID
		if nid == "" {
			nid = "sid-startevent"
		}
		return &model.FlowNode{
			NodeID:    nid,
			Type:      "start",
			Name:      node.Name,
			ChildNode: convertTreeNode(node.ChildNode),
		}
	case "approver", "notifier":
		st := mapSetType(node.SetType)
		fn := &model.FlowNode{
			NodeID:    node.NodeID,
			Type:      node.Type,
			Name:      node.Name,
			SetType:   st,
			ChildNode: convertTreeNode(node.ChildNode),
		}
		if node.Type == "approver" {
			fn.ApproveMode = mapApproveMode(node.ExamineMode)
		}
		if st == "specific" {
			fn.UserIDs = userIDsOf(node)
		}
		if st == "leader" {
			lvl := node.DirectorLevel
			if node.SetType == 3 {
				lvl = node.ExamineEndDirectorLevel
			}
			if lvl <= 0 {
				lvl = 1
			}
			fn.DirectorLevel = &lvl
		}
		return fn
	default:
		if len(node.ConditionNodes) > 0 {
			return convertTreeNode(node.ConditionNodes[0])
		}
		return convertTreeNode(node.ChildNode)
	}
}

func ConvertResourceToFlow(resource string) *model.FlowNode {
	var raw rawTreeNode
	if err := json.Unmarshal([]byte(resource), &raw); err != nil {
		return nil
	}
	return convertTreeNode(&raw)
}

var vacateRE = regexp.MustCompile(`(^|[^加])假`)

func InferCategoryAndSchema(name string) (string, model.FormSchema) {
	isVacate := strings.Contains(name, "请假") || vacateRE.MatchString(name)
	isOvertime := strings.Contains(name, "加班")

	timeFields := []model.FieldDef{
		{Key: "startTime", Type: "date", Label: "开始时间", Required: true},
		{Key: "endTime", Type: "date", Label: "结束时间", Required: true},
	}
	tailFields := []model.FieldDef{
		{Key: "description", Type: "textarea", Label: "事由", Required: true},
		{Key: "other", Type: "textarea", Label: "其他", Required: false},
	}

	if isVacate {
		vacOpts := make([]model.FieldOption, len(seed.VacateTypes))
		for i, t := range seed.VacateTypes {
			vacOpts[i] = model.FieldOption{Label: t, Value: t}
		}
		schema := make(model.FormSchema, 0, 5)
		schema = append(schema, model.FieldDef{
			Key: "type", Type: "select", Label: "请假类型", Required: true, Options: vacOpts,
		})
		schema = append(schema, timeFields...)
		schema = append(schema, tailFields...)
		return "vacate", schema
	}
	if isOvertime {
		schema := make(model.FormSchema, 0, 4)
		schema = append(schema, timeFields...)
		schema = append(schema, tailFields...)
		return "overtime", schema
	}
	return "custom", tailFields
}

func VarToFormData(varStr string) map[string]any {
	if strings.TrimSpace(varStr) == "" {
		return map[string]any{}
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(varStr), &m); err != nil || m == nil {
		return map[string]any{}
	}
	return m
}

func ConvertNodeInfos(nodeInfosStr string) []model.NodeInfo {
	var arr []LegacyNodeInfo
	if err := json.Unmarshal([]byte(nodeInfosStr), &arr); err != nil {
		return []model.NodeInfo{}
	}
	out := make([]model.NodeInfo, 0, len(arr))
	for _, n := range arr {
		at := n.AproverType
		if at == "" {
			at = n.Type
		}
		if at == "end" || (n.Type == "" && n.AproverType == "") {
			continue
		}
		if n.Type == "starter" || at == "start" {
			nid := n.NodeID
			if nid == "" {
				nid = "0"
			}
			out = append(out, model.NodeInfo{
				NodeID:      nid,
				Type:        "start",
				ApproverIDs: ParseIDs(n.AproverID),
				MemberCount: 1,
				IsSystem:    true,
			})
			continue
		}
		ids := ParseIDs(n.AproverID)
		isNotifier := n.Type == "notifier" || at == "notifier"
		mode := "or"
		if n.ActType == "and" {
			mode = "cosign"
		}
		mc := n.MemberCount
		if mc <= 0 {
			mc = len(ids)
		}
		ni := model.NodeInfo{
			NodeID:      n.NodeID,
			Type:        "approver",
			ApproveMode: mode,
			SetType:     mapSetType(n.SetType),
			ApproverIDs: ids,
			MemberCount: mc,
			IsSystem:    isNotifier,
		}
		if isNotifier {
			ni.Type = "notifier"
			ni.ApproveMode = ""
		}
		out = append(out, ni)
	}
	return out
}

func StepToSeqIdx(step int) int {
	if step >= 0 {
		return step
	}
	return 0
}

func ActTypeToMode(actType string) string {
	if actType == "and" {
		return "cosign"
	}
	return "or"
}

func IdentityToActor(il LegacyIdentitylink) (role, action string, isSystem int) {
	if il.Type == "notifier" {
		role = "cc"
	} else {
		role = "approver"
	}
	switch il.State {
	case 1:
		action = "approved"
	case 2:
		action = "rejected"
	case 3:
		action = "withdrawn"
	default:
		action = "pending"
	}
	if role == "cc" || il.IsSystem != 0 {
		isSystem = 1
	}
	return role, action, isSystem
}

func IdentityToEventAction(state int) string {
	switch state {
	case 1:
		return "approve"
	case 2:
		return "reject"
	case 3:
		return "withdraw"
	default:
		return ""
	}
}
