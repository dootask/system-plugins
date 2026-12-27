package seed

import (
	"database/sql"
	"encoding/json"
	"time"

	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
	"dootask-approve/internal/repo"
)

const reimburseEscalateAmount = 5000

// VacateTypes matches legacy types/vars.go VacateTypes.
var VacateTypes = []string{
	"年假", "事假", "病假", "调休假", "产假", "婚假", "丧假", "陪产假", "哺乳假", "产检假", "其他",
}

// BuiltinTemplate defines a built-in approval template.
type BuiltinTemplate struct {
	Name     string
	Category string
	Icon     string
	Schema   model.FormSchema
	Flow     model.FlowNode
	Sort     int64
}

func f64(v float64) *float64 { return &v }
func iPtr(v int) *int        { return &v }
func bPtr(v bool) *bool      { return &v }
func sPtr(v string) *string  { return &v }

func opts(labels ...string) []model.FieldOption {
	out := make([]model.FieldOption, len(labels))
	for i, l := range labels {
		out[i] = model.FieldOption{Label: l, Value: l}
	}
	return out
}

func reasonField(label string) model.FieldDef {
	return model.FieldDef{Key: "reason", Type: "textarea", Label: label, Required: true, Props: &model.FieldProps{Rows: iPtr(3)}}
}

func noteField(label string) model.FieldDef {
	return model.FieldDef{Key: "note", Type: "textarea", Label: label, Props: &model.FieldProps{Rows: iPtr(3)}}
}

func filesField(label string) model.FieldDef {
	return model.FieldDef{Key: "files", Type: "file", Label: label, Props: &model.FieldProps{Multiple: bPtr(true)}}
}

func leaderFlow(name string, dueHours *float64) model.FlowNode {
	return model.FlowNode{
		NodeID: "start",
		Type:   "start",
		ChildNode: &model.FlowNode{
			NodeID:        "approver-1",
			Type:          "approver",
			Name:          name,
			SetType:       "leader",
			ApproveMode:   "or",
			DirectorLevel: iPtr(1),
			DueHours:      dueHours,
		},
	}
}

func reimburseFlow() model.FlowNode {
	highBranchTail := &model.FlowNode{
		NodeID:        "approver-high",
		Type:          "approver",
		Name:          "逐级主管审批",
		SetType:       "leader",
		ApproveMode:   "or",
		DirectorLevel: iPtr(2),
	}
	lowBranchTail := &model.FlowNode{
		NodeID:        "approver-low-1",
		Type:          "approver",
		Name:          "直属主管审批",
		SetType:       "leader",
		ApproveMode:   "or",
		DirectorLevel: iPtr(1),
	}
	return model.FlowNode{
		NodeID: "start",
		Type:   "start",
		ChildNode: &model.FlowNode{
			NodeID: "route-amount",
			Type:   "route",
			Name:   "按金额分流",
			ConditionNodes: []model.ConditionBranch{
				{
					NodeID:     "branch-high",
					Name:       "金额 > 5000",
					Conditions: []model.Condition{{Field: "amount", Op: "gt", Value: reimburseEscalateAmount}},
					ChildNode:  highBranchTail,
				},
				{
					NodeID:     "branch-low",
					Name:       "默认（普通额度）",
					Conditions: []model.Condition{},
					ChildNode:  lowBranchTail,
				},
			},
		},
	}
}

// BuiltinTemplates contains all 24 built-in templates matching lib/seed/builtin.ts 1:1.
var BuiltinTemplates = []BuiltinTemplate{
	// 假勤
	{
		Name: "请假", Category: "attendance", Icon: "🌴", Sort: 1,
		Schema: model.FormSchema{
			{Key: "leaveType", Type: "select", Label: "请假类型", Required: true, Options: opts(VacateTypes...)},
			{Key: "startTime", Type: "datetime", Label: "开始时间", Required: true},
			{Key: "endTime", Type: "datetime", Label: "结束时间", Required: true},
			{Key: "days", Type: "number", Label: "请假天数", Required: true, Rules: &model.FieldRules{Min: f64(0.5)}, Props: &model.FieldProps{Step: f64(0.5)}},
			{Key: "reason", Type: "textarea", Label: "请假事由", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
		},
		Flow: leaderFlow("请假审批", nil),
	},
	{
		Name: "出差", Category: "attendance", Icon: "✈️", Sort: 2,
		Schema: model.FormSchema{
			{
				Key: "trips", Type: "table", Label: "行程安排", Required: true,
				Columns: []model.FieldDef{
					{Key: "from", Type: "text", Label: "出发地", Required: true},
					{Key: "to", Type: "text", Label: "目的地", Required: true},
					{Key: "departDate", Type: "date", Label: "出发日期", Required: true},
					{Key: "returnDate", Type: "date", Label: "返回日期"},
					{Key: "transport", Type: "text", Label: "交通方式"},
				},
			},
			{Key: "companions", Type: "user", Label: "同行人", Props: &model.FieldProps{Multiple: bPtr(true)}},
			{Key: "attachments", Type: "file", Label: "附件", Props: &model.FieldProps{Multiple: bPtr(true)}},
			{Key: "reason", Type: "textarea", Label: "出差事由", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
		},
		Flow: leaderFlow("出差审批", nil),
	},
	{
		Name: "外出", Category: "attendance", Icon: "🚪", Sort: 3,
		Schema: model.FormSchema{
			{Key: "startTime", Type: "datetime", Label: "开始时间", Required: true},
			{Key: "endTime", Type: "datetime", Label: "结束时间", Required: true},
			{Key: "place", Type: "text", Label: "外出地点", Required: true},
			reasonField("外出事由"),
		},
		Flow: leaderFlow("外出审批", nil),
	},
	{
		Name: "加班", Category: "attendance", Icon: "🌙", Sort: 4,
		Schema: model.FormSchema{
			{Key: "startTime", Type: "datetime", Label: "开始时间", Required: true},
			{Key: "endTime", Type: "datetime", Label: "结束时间", Required: true},
			{Key: "hours", Type: "number", Label: "加班时长(小时)", Required: true, Rules: &model.FieldRules{Min: f64(0.5)}, Props: &model.FieldProps{Step: f64(0.5)}},
			{Key: "reason", Type: "textarea", Label: "加班事由", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
		},
		Flow: leaderFlow("加班审批", nil),
	},

	// 行政
	{
		Name: "会议室预定", Category: "admin", Icon: "📅", Sort: 5,
		Schema: model.FormSchema{
			{Key: "topic", Type: "text", Label: "会议主题", Required: true},
			{Key: "startTime", Type: "datetime", Label: "开始时间", Required: true},
			{Key: "endTime", Type: "datetime", Label: "结束时间", Required: true},
			{Key: "attendees", Type: "user", Label: "参会人", Props: &model.FieldProps{Multiple: bPtr(true)}},
			reasonField("会议用途"),
		},
		Flow: leaderFlow("会议室预定审批", nil),
	},
	{
		Name: "物品领用", Category: "admin", Icon: "📦", Sort: 6,
		Schema: model.FormSchema{
			{Key: "item", Type: "text", Label: "领用物品", Required: true},
			{Key: "qty", Type: "number", Label: "数量", Required: true, Rules: &model.FieldRules{Min: f64(1)}},
			reasonField("领用用途"),
			filesField("附件"),
		},
		Flow: leaderFlow("物品领用审批", nil),
	},
	{
		Name: "物品维修", Category: "admin", Icon: "🔧", Sort: 7,
		Schema: model.FormSchema{
			{Key: "item", Type: "text", Label: "报修物品", Required: true},
			{Key: "fault", Type: "textarea", Label: "故障描述", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
			filesField("故障图片"),
		},
		Flow: leaderFlow("物品维修审批", nil),
	},
	{
		Name: "用章", Category: "admin", Icon: "🖊️", Sort: 8,
		Schema: model.FormSchema{
			{Key: "sealType", Type: "select", Label: "用章类型", Required: true, Options: opts("公章", "合同章", "财务章", "法人章", "其他")},
			{Key: "docName", Type: "text", Label: "文件名称", Required: true},
			reasonField("用章用途"),
			filesField("附件"),
		},
		Flow: leaderFlow("用章审批", nil),
	},
	{
		Name: "用车", Category: "admin", Icon: "🚗", Sort: 9,
		Schema: model.FormSchema{
			{Key: "useTime", Type: "datetime", Label: "用车时间", Required: true},
			{Key: "returnTime", Type: "datetime", Label: "预计归还"},
			{Key: "destination", Type: "text", Label: "目的地", Required: true},
			reasonField("用车事由"),
		},
		Flow: leaderFlow("用车审批", nil),
	},
	{
		Name: "公文流转", Category: "admin", Icon: "📃", Sort: 10,
		Schema: model.FormSchema{
			{Key: "title", Type: "text", Label: "公文标题", Required: true},
			{Key: "docType", Type: "select", Label: "公文类型", Options: opts("请示", "报告", "通知", "函", "其他")},
			{Key: "content", Type: "textarea", Label: "正文", Required: true, Props: &model.FieldProps{Rows: iPtr(4)}},
			filesField("附件"),
		},
		Flow: leaderFlow("公文流转审批", nil),
	},
	{
		Name: "通用审批", Category: "admin", Icon: "📋", Sort: 11,
		Schema: model.FormSchema{
			{Key: "title", Type: "text", Label: "事项标题", Required: true},
			reasonField("事项说明"),
			filesField("附件"),
		},
		Flow: leaderFlow("通用审批", nil),
	},

	// 财务
	{
		Name: "报销", Category: "finance", Icon: "💰", Sort: 12,
		Schema: model.FormSchema{
			{Key: "amount", Type: "money", Label: "报销总额", Required: true, Rules: &model.FieldRules{Min: f64(0)}, Hint: "超过 5000 元将升级至上级主管审批"},
			{
				Key: "items", Type: "table", Label: "费用明细", Required: true,
				Columns: []model.FieldDef{
					{Key: "category", Type: "text", Label: "费用类别", Required: true},
					{Key: "amount", Type: "money", Label: "金额", Required: true, Rules: &model.FieldRules{Min: f64(0)}},
					{Key: "note", Type: "text", Label: "备注"},
				},
			},
			{Key: "invoices", Type: "file", Label: "票据附件", Props: &model.FieldProps{Multiple: bPtr(true)}},
			{Key: "reason", Type: "textarea", Label: "报销事由", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
		},
		Flow: reimburseFlow(),
	},
	{
		Name: "费用", Category: "finance", Icon: "🧾", Sort: 13,
		Schema: model.FormSchema{
			{Key: "feeType", Type: "select", Label: "费用类型", Required: true, Options: opts("办公费", "差旅费", "招待费", "交通费", "通讯费", "其他")},
			{Key: "amount", Type: "money", Label: "金额", Required: true, Rules: &model.FieldRules{Min: f64(0)}},
			reasonField("费用说明"),
			filesField("票据"),
		},
		Flow: leaderFlow("费用审批", nil),
	},
	{
		Name: "付款", Category: "finance", Icon: "💴", Sort: 14,
		Schema: model.FormSchema{
			{Key: "payee", Type: "text", Label: "收款方", Required: true},
			{Key: "amount", Type: "money", Label: "付款金额", Required: true, Rules: &model.FieldRules{Min: f64(0)}},
			reasonField("付款事由"),
			filesField("附件"),
		},
		Flow: leaderFlow("付款审批", nil),
	},
	{
		Name: "合同审批", Category: "finance", Icon: "📄", Sort: 15,
		Schema: model.FormSchema{
			{Key: "name", Type: "text", Label: "合同名称", Required: true},
			{Key: "party", Type: "text", Label: "对方单位"},
			{Key: "amount", Type: "money", Label: "合同金额", Rules: &model.FieldRules{Min: f64(0)}},
			filesField("合同附件"),
			noteField("说明"),
		},
		Flow: leaderFlow("合同审批", nil),
	},
	{
		Name: "采购", Category: "finance", Icon: "🛒", Sort: 16,
		Schema: model.FormSchema{
			{
				Key: "items", Type: "table", Label: "采购清单", Required: true,
				Columns: []model.FieldDef{
					{Key: "name", Type: "text", Label: "物品", Required: true},
					{Key: "qty", Type: "number", Label: "数量", Required: true, Rules: &model.FieldRules{Min: f64(1)}},
					{Key: "price", Type: "money", Label: "预估单价", Rules: &model.FieldRules{Min: f64(0)}},
				},
			},
			{Key: "budget", Type: "money", Label: "预算金额", Required: true, Rules: &model.FieldRules{Min: f64(0)}},
			reasonField("采购事由"),
			filesField("附件"),
		},
		Flow: leaderFlow("采购审批", nil),
	},
	{
		Name: "活动经费", Category: "finance", Icon: "🎉", Sort: 17,
		Schema: model.FormSchema{
			{Key: "name", Type: "text", Label: "活动名称", Required: true},
			{Key: "date", Type: "date", Label: "活动日期"},
			{Key: "budget", Type: "money", Label: "预算金额", Required: true, Rules: &model.FieldRules{Min: f64(0)}},
			reasonField("活动方案"),
			filesField("附件"),
		},
		Flow: leaderFlow("活动经费审批", nil),
	},

	// 人事
	{
		Name: "入职申请", Category: "hr", Icon: "🧑‍💼", Sort: 18,
		Schema: model.FormSchema{
			{Key: "name", Type: "text", Label: "姓名", Required: true},
			{Key: "dept", Type: "dept", Label: "拟入职部门"},
			{Key: "position", Type: "text", Label: "拟任岗位"},
			{Key: "date", Type: "date", Label: "入职日期"},
			noteField("备注"),
			filesField("附件"),
		},
		Flow: leaderFlow("入职审批", nil),
	},
	{
		Name: "转正申请", Category: "hr", Icon: "📈", Sort: 19,
		Schema: model.FormSchema{
			{Key: "hireDate", Type: "date", Label: "入职日期"},
			{Key: "date", Type: "date", Label: "转正日期", Required: true},
			{Key: "summary", Type: "textarea", Label: "转正述职", Required: true, Props: &model.FieldProps{Rows: iPtr(4)}},
			filesField("附件"),
		},
		Flow: leaderFlow("转正审批", nil),
	},
	{
		Name: "调动申请", Category: "hr", Icon: "🔀", Sort: 20,
		Schema: model.FormSchema{
			{Key: "fromDept", Type: "dept", Label: "现部门"},
			{Key: "toDept", Type: "dept", Label: "拟调入部门", Required: true},
			reasonField("调动原因"),
			{Key: "date", Type: "date", Label: "生效日期"},
		},
		Flow: leaderFlow("调动审批", nil),
	},
	{
		Name: "离职申请", Category: "hr", Icon: "👋", Sort: 21,
		Schema: model.FormSchema{
			{Key: "date", Type: "date", Label: "离职日期", Required: true},
			reasonField("离职原因"),
			{Key: "handover", Type: "textarea", Label: "工作交接说明", Props: &model.FieldProps{Rows: iPtr(3)}},
			filesField("附件"),
		},
		Flow: leaderFlow("离职审批", nil),
	},
	{
		Name: "绩效", Category: "hr", Icon: "📊", Sort: 22,
		Schema: model.FormSchema{
			{Key: "period", Type: "text", Label: "考核周期", Required: true},
			{Key: "summary", Type: "textarea", Label: "自评", Required: true, Props: &model.FieldProps{Rows: iPtr(4)}},
			filesField("附件"),
		},
		Flow: leaderFlow("绩效审批", nil),
	},
	{
		Name: "招聘需求", Category: "hr", Icon: "💼", Sort: 23,
		Schema: model.FormSchema{
			{Key: "position", Type: "text", Label: "招聘岗位", Required: true},
			{Key: "count", Type: "number", Label: "招聘人数", Required: true, Rules: &model.FieldRules{Min: f64(1)}},
			{Key: "dept", Type: "dept", Label: "需求部门"},
			{Key: "requirement", Type: "textarea", Label: "岗位要求", Required: true, Props: &model.FieldProps{Rows: iPtr(4)}},
			{Key: "date", Type: "date", Label: "期望到岗"},
		},
		Flow: leaderFlow("招聘审批", nil),
	},

	// 其他
	{
		Name: "评审", Category: "other", Icon: "📋", Sort: 24,
		Schema: model.FormSchema{
			{
				Key: "reviewType", Type: "select", Label: "评审类型", Required: true,
				Options: []model.FieldOption{
					{Label: "需求评审", Value: "requirement"},
					{Label: "设计评审", Value: "design"},
					{Label: "代码评审", Value: "code"},
					{Label: "方案评审", Value: "proposal"},
					{Label: "其他", Value: "other"},
				},
			},
			{Key: "materials", Type: "file", Label: "评审资料", Required: true, Props: &model.FieldProps{Multiple: bPtr(true)}},
			{Key: "reviewers", Type: "user", Label: "评审人", Required: true, Props: &model.FieldProps{Multiple: bPtr(true)}, Rules: &model.FieldRules{MinItems: iPtr(1)}},
			{Key: "reason", Type: "textarea", Label: "评审说明", Required: true, Props: &model.FieldProps{Rows: iPtr(3)}},
		},
		Flow: leaderFlow("评审审批", f64(24)),
	},
}

var builtinNameEN = map[string]string{
	"请假":    "Leave",
	"出差":    "Business Trip",
	"外出":    "Going Out",
	"加班":    "Overtime",
	"会议室预定": "Meeting Room Booking",
	"物品领用":  "Item Requisition",
	"物品维修":  "Item Repair",
	"用章":    "Seal Usage",
	"用车":    "Vehicle Use",
	"公文流转":  "Document Circulation",
	"通用审批":  "General Approval",
	"报销":    "Reimbursement",
	"费用":    "Expense",
	"付款":    "Payment",
	"合同审批":  "Contract Approval",
	"采购":    "Procurement",
	"活动经费":  "Event Budget",
	"入职申请":  "Onboarding Application",
	"转正申请":  "Regularization Application",
	"调动申请":  "Transfer Application",
	"离职申请":  "Resignation Application",
	"绩效":    "Performance",
	"招聘需求":  "Recruitment Request",
	"评审":    "Review",
}

// LocalizeTemplateName returns the Chinese name for zh/zh-CHT, and English name for other locales.
func LocalizeTemplateName(name string, locale i18n.Locale) string {
	if locale == "zh" || locale == "zh-CHT" {
		return name
	}
	if en, ok := builtinNameEN[name]; ok {
		return en
	}
	return name
}

// CreatedDef records a newly created template summary.
type CreatedDef struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// Result is returned by SeedBuiltinTemplates and EnsureBuiltinSeeded.
type Result struct {
	Created []CreatedDef `json:"created"`
	Skipped bool         `json:"skipped"`
}

// SeedBuiltinTemplates idempotently inserts any missing built-in templates (dedup by name).
func SeedBuiltinTemplates(db *sql.DB) (Result, error) {
	defs, err := repo.ListDefs(db, false)
	if err != nil {
		return Result{Created: []CreatedDef{}}, err
	}
	existing := make(map[string]bool, len(defs))
	for _, d := range defs {
		existing[d.Name] = true
	}

	created := make([]CreatedDef, 0)
	for _, tpl := range BuiltinTemplates {
		if existing[tpl.Name] {
			continue
		}
		fsJSON, _ := json.Marshal(tpl.Schema)
		fnJSON, _ := json.Marshal(tpl.Flow)
		d, err := repo.CreateDef(db, repo.ProcDefInput{
			Name:       tpl.Name,
			Category:   tpl.Category,
			Icon:       sPtr(tpl.Icon),
			FormSchema: string(fsJSON),
			FlowNodes:  string(fnJSON),
			SortOrder:  tpl.Sort,
		}, 0)
		if err != nil {
			return Result{Created: created}, err
		}
		created = append(created, CreatedDef{ID: d.ID, Name: d.Name})
	}
	return Result{Created: created, Skipped: len(created) == 0}, nil
}

// EnsureBuiltinSeeded seeds built-in templates once on a completely empty database.
func EnsureBuiltinSeeded(db *sql.DB) (Result, error) {
	if val, ok, err := repo.GetSetting(db, repo.SettingBuiltinSeeded); err != nil {
		return Result{Created: []CreatedDef{}}, err
	} else if ok && val != "" {
		return Result{Created: []CreatedDef{}, Skipped: true}, nil
	}

	defs, err := repo.ListDefs(db, false)
	if err != nil {
		return Result{Created: []CreatedDef{}}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if len(defs) > 0 {
		_ = repo.SetSetting(db, repo.SettingBuiltinSeeded, &now)
		return Result{Created: []CreatedDef{}, Skipped: true}, nil
	}

	res, err := SeedBuiltinTemplates(db)
	if err != nil {
		return res, err
	}
	_ = repo.SetSetting(db, repo.SettingBuiltinSeeded, &now)
	return res, nil
}
