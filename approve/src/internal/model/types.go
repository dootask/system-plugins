package model

// AuthUser represents the verified request user.
type AuthUser struct {
	UserID   int64  `json:"userId"`
	Nickname string `json:"nickname"`
	Email    string `json:"email,omitempty"`
	IsAdmin  bool   `json:"isAdmin"`
}

// DeptLite represents a DooTask department.
type DeptLite struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	ParentID int64  `json:"parent_id"`
	Level    int64  `json:"level"`
}

// UserLite represents a resolved DooTask user.
type UserLite struct {
	UserID   int64  `json:"userid"`
	Nickname string `json:"nickname"`
	Email    string `json:"email,omitempty"`
	Avatar   string `json:"avatar,omitempty"`
	Fallback bool   `json:"fallback,omitempty"`
}

// Attachment represents an uploaded file stored locally by the plugin.
type Attachment struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	Size int64  `json:"size"`
	Mime string `json:"mime"`
}

// CommentImage is structurally identical to Attachment.
type CommentImage = Attachment

// ProcDefRow maps 1:1 to SQLite table proc_def.
type ProcDefRow struct {
	ID         int64   `json:"id"`
	Name       string  `json:"name"`
	Category   string  `json:"category"`
	Icon       *string `json:"icon"`
	FormSchema string  `json:"form_schema"`
	FlowNodes  string  `json:"flow_nodes"`
	StartScope *string `json:"start_scope"`
	Version    int64   `json:"version"`
	Status     string  `json:"status"`
	SortOrder  int64   `json:"sort_order"`
	CreatedBy  int64   `json:"created_by"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
}

// ProcInstRow maps 1:1 to SQLite table proc_inst.
type ProcInstRow struct {
	ID            int64   `json:"id"`
	DefID         int64   `json:"def_id"`
	DefVersion    int64   `json:"def_version"`
	Title         string  `json:"title"`
	FormData      string  `json:"form_data"`
	InitiatorID   int64   `json:"initiator_id"`
	DeptID        *int64  `json:"dept_id"`
	Status        string  `json:"status"`
	State         int     `json:"state"`
	NodeSequence  string  `json:"node_sequence"`
	CurNodeSeqIdx int     `json:"cur_node_seq_idx"`
	CurNodeID     *string `json:"cur_node_id"`
	CreatedAt     string  `json:"created_at"`
	UpdatedAt     string  `json:"updated_at"`
	FinishedAt    *string `json:"finished_at"`
}

// ProcTaskRow maps 1:1 to SQLite table proc_task.
type ProcTaskRow struct {
	ID             int64   `json:"id"`
	InstID         int64   `json:"inst_id"`
	NodeID         string  `json:"node_id"`
	NodeSeqIdx     int     `json:"node_seq_idx"`
	NodeName       *string `json:"node_name"`
	ApproveMode    string  `json:"approve_mode"`
	AssigneeID     *int64  `json:"assignee_id"`
	TotalApprovers int     `json:"total_approvers"`
	PendingCount   int     `json:"pending_count"`
	AgreeCount     int     `json:"agree_count"`
	IsFinished     int     `json:"is_finished"`
	State          string  `json:"state"`
	Comment        *string `json:"comment"`
	DueAt          *string `json:"due_at"`
	ActedAt        *string `json:"acted_at"`
	CreatedAt      string  `json:"created_at"`
}

// ProcActorRow maps 1:1 to SQLite table proc_actor.
type ProcActorRow struct {
	ID         int64   `json:"id"`
	InstID     int64   `json:"inst_id"`
	TaskID     *int64  `json:"task_id"`
	NodeSeqIdx int     `json:"node_seq_idx"`
	UserID     int64   `json:"userid"`
	Role       string  `json:"role"`
	Action     string  `json:"action"`
	Comment    *string `json:"comment"`
	IsSystem   int     `json:"is_system"`
	CreatedAt  string  `json:"created_at"`
}

// ProcEventRow maps 1:1 to SQLite table proc_event (with parsed attachments).
type ProcEventRow struct {
	ID          int64          `json:"id"`
	InstID      int64          `json:"inst_id"`
	TaskID      *int64         `json:"task_id"`
	ActorID     int64          `json:"actor_id"`
	Action      string         `json:"action"`
	Remark      *string        `json:"remark"`
	Attachments []CommentImage `json:"attachments"`
	CreatedAt   string         `json:"created_at"`
}

// ProcAttachmentRow maps 1:1 to SQLite table proc_attachment.
type ProcAttachmentRow struct {
	ID         int64   `json:"id"`
	InstID     int64   `json:"inst_id"`
	FieldKey   *string `json:"field_key"`
	FileID     *int64  `json:"file_id"`
	LocalPath  *string `json:"local_path"`
	URL        *string `json:"url"`
	Name       *string `json:"name"`
	Size       *int64  `json:"size"`
	Ext        *string `json:"ext"`
	Mime       *string `json:"mime"`
	UploadedBy int64   `json:"uploaded_by"`
	CreatedAt  string  `json:"created_at"`
}

// ProcMsgRow maps 1:1 to SQLite table proc_msg.
type ProcMsgRow struct {
	ID        int64  `json:"id"`
	InstID    int64  `json:"inst_id"`
	TaskID    *int64 `json:"task_id"`
	UserID    int64  `json:"userid"`
	DialogID  *int64 `json:"dialog_id"`
	MsgID     *int64 `json:"msg_id"`
	Kind      string `json:"kind"`
	CreatedAt string `json:"created_at"`
}

// CategoryItem represents a template category group.
type CategoryItem struct {
	Code      string  `json:"code"`
	Name      *string `json:"name"`
	SortOrder int     `json:"sort_order"`
}

// InstSummary is returned in list responses.
type InstSummary struct {
	ID          int64   `json:"id"`
	DefID       int64   `json:"def_id"`
	Title       string  `json:"title"`
	InitiatorID int64   `json:"initiator_id"`
	Status      string  `json:"status"`
	State       int     `json:"state"`
	CurNodeID   *string `json:"cur_node_id"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
	FinishedAt  *string `json:"finished_at"`
}

// InstDetailMeta is the inst field in GET /api/insts/:id.
type InstDetailMeta struct {
	InstSummary
	DefVersion int64  `json:"def_version"`
	DeptID     *int64 `json:"dept_id"`
}

// DefSummary is returned by GET /api/defs.
type DefSummary struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Category  string  `json:"category"`
	Icon      *string `json:"icon"`
	Version   int64   `json:"version"`
	SortOrder int64   `json:"sort_order"`
}

// AdminDefSummary is returned by GET /api/defs?all=1.
type AdminDefSummary struct {
	ID        int64   `json:"id"`
	Name      string  `json:"name"`
	Category  string  `json:"category"`
	Icon      *string `json:"icon"`
	Version   int64   `json:"version"`
	Status    string  `json:"status"`
	SortOrder int64   `json:"sort_order"`
	UpdatedAt string  `json:"updated_at"`
}

// FieldOption is an option for select/multiselect fields.
type FieldOption struct {
	Label string `json:"label"`
	Value any    `json:"value"`
}

// FieldRules defines validation constraints on a form field.
type FieldRules struct {
	Min       *float64 `json:"min,omitempty"`
	Max       *float64 `json:"max,omitempty"`
	MinLength *int     `json:"minLength,omitempty"`
	MaxLength *int     `json:"maxLength,omitempty"`
	Pattern   string   `json:"pattern,omitempty"`
	MinItems  *int     `json:"minItems,omitempty"`
	MaxItems  *int     `json:"maxItems,omitempty"`
}

// FieldProps defines UI/behavior extras on a form field.
type FieldProps struct {
	Placeholder string   `json:"placeholder,omitempty"`
	Step        *float64 `json:"step,omitempty"`
	Currency    string   `json:"currency,omitempty"`
	Multiple    *bool    `json:"multiple,omitempty"`
	Text        string   `json:"text,omitempty"`
	Rows        *int     `json:"rows,omitempty"`
}

// FieldDef defines a single form field in proc_def.form_schema.
type FieldDef struct {
	Key      string        `json:"key"`
	Type     string        `json:"type"`
	Label    string        `json:"label"`
	Required bool          `json:"required,omitempty"`
	Options  []FieldOption `json:"options,omitempty"`
	Columns  []FieldDef    `json:"columns,omitempty"`
	Rules    *FieldRules   `json:"rules,omitempty"`
	Props    *FieldProps   `json:"props,omitempty"`
	Hint     string        `json:"hint,omitempty"`
}

// FormSchema is an array of field definitions.
type FormSchema = []FieldDef

// NodeInfo is an element of the flattened linear proc_inst.node_sequence.
type NodeInfo struct {
	NodeID      string   `json:"nodeId"`
	Type        string   `json:"type"`
	ApproveMode string   `json:"approveMode,omitempty"`
	SetType     string   `json:"settype,omitempty"`
	ApproverIDs []int64  `json:"approverIds"`
	MemberCount int      `json:"memberCount"`
	IsSystem    bool     `json:"isSystem"`
	Name        string   `json:"name,omitempty"`
	DueHours    *float64 `json:"dueHours,omitempty"`
}

// FlowNode is a node in the flow tree stored in proc_def.flow_nodes.
type FlowNode struct {
	NodeID         string            `json:"nodeId"`
	Type           string            `json:"type"`
	Name           string            `json:"name,omitempty"`
	ChildNode      *FlowNode         `json:"childNode,omitempty"`
	SetType        string            `json:"settype,omitempty"`
	ApproveMode    string            `json:"approveMode,omitempty"`
	UserIDs        []int64           `json:"userIds,omitempty"`
	RoleIDs        []int64           `json:"roleIds,omitempty"`
	DirectorLevel  *int              `json:"directorLevel,omitempty"`
	DueHours       *float64          `json:"dueHours,omitempty"`
	ConditionNodes []ConditionBranch `json:"conditionNodes,omitempty"`
}

// ConditionBranch is a branch inside a route node.
type ConditionBranch struct {
	NodeID     string      `json:"nodeId"`
	Name       string      `json:"name,omitempty"`
	Conditions []Condition `json:"conditions,omitempty"`
	ChildNode  *FlowNode   `json:"childNode,omitempty"`
}

// Condition is a single predicate evaluated against formData.
type Condition struct {
	Field string `json:"field"`
	Op    string `json:"op"`
	Value any    `json:"value"`
}

// InstState constants matching proc_inst.state.
const (
	InstStatePending   = 0
	InstStateRunning   = 1
	InstStateApproved  = 2
	InstStateRejected  = 3
	InstStateWithdrawn = 4
	InstStateVoided    = 5
)

// BackupEntry represents a backup file in the backups directory.
type BackupEntry struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt string `json:"createdAt"`
}
