package form

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"dootask-approve/internal/i18n"
	"dootask-approve/internal/model"
)

var validFieldTypes = map[string]bool{
	"text":        true,
	"textarea":    true,
	"number":      true,
	"money":       true,
	"date":        true,
	"datetime":    true,
	"daterange":   true,
	"select":      true,
	"multiselect": true,
	"user":        true,
	"dept":        true,
	"table":       true,
	"file":        true,
	"desc":        true,
}

var fieldKeyRE = regexp.MustCompile(`^[A-Za-z_]\w*$`)

// ToFloat64 attempts to parse a JSON value as a finite float64 (matching JS Number()).
func ToFloat64(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0, false
		}
		return x, true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(s, 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

// IsEmpty mirrors lib/form/validate.ts isEmpty.
func IsEmpty(fieldType string, v any) bool {
	if v == nil {
		return true
	}
	switch fieldType {
	case "text", "textarea", "date", "datetime":
		return strings.TrimSpace(fmt.Sprint(v)) == ""
	case "number", "money":
		if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
			return true
		}
		_, ok := ToFloat64(v)
		return !ok
	case "daterange":
		arr, ok := v.([]any)
		if !ok || len(arr) != 2 {
			return true
		}
		return isTruthyEmpty(arr[0]) || isTruthyEmpty(arr[1])
	case "select":
		s, ok := v.(string)
		return ok && s == ""
	case "multiselect", "user", "dept", "file", "table":
		arr, ok := v.([]any)
		return !ok || len(arr) == 0
	default:
		return false
	}
}

func isTruthyEmpty(v any) bool {
	if v == nil {
		return true
	}
	if s, ok := v.(string); ok {
		return s == ""
	}
	return false
}

func isBlankRow(columns []model.FieldDef, row any) bool {
	m, _ := row.(map[string]any)
	for _, c := range columns {
		if c.Type == "desc" {
			continue
		}
		var val any
		if m != nil {
			val = m[c.Key]
		}
		if !IsEmpty(c.Type, val) {
			return false
		}
	}
	return true
}

func filledRows(field model.FieldDef, v any) []any {
	arr, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]any, 0, len(arr))
	for _, row := range arr {
		if !isBlankRow(field.Columns, row) {
			out = append(out, row)
		}
	}
	return out
}

// DropBlankRows removes completely blank rows from table fields before validation & storage.
func DropBlankRows(schema model.FormSchema, data map[string]any) map[string]any {
	out := make(map[string]any, len(data))
	for k, v := range data {
		out[k] = v
	}
	for _, f := range schema {
		if f.Type == "table" {
			if _, ok := out[f.Key].([]any); ok {
				rows := filledRows(f, out[f.Key])
				if rows == nil {
					rows = []any{}
				}
				out[f.Key] = rows
			}
		}
	}
	return out
}

func checkRules(field model.FieldDef, v any, t i18n.TFunc) string {
	r := field.Rules
	if r == nil {
		return ""
	}
	label := field.Label
	switch field.Type {
	case "number", "money":
		n, ok := ToFloat64(v)
		if !ok {
			return t("form.err.number", i18n.Params{"label": label})
		}
		if r.Min != nil && n < *r.Min {
			return t("form.err.min", i18n.Params{"label": label, "min": formatNum(*r.Min)})
		}
		if r.Max != nil && n > *r.Max {
			return t("form.err.max", i18n.Params{"label": label, "max": formatNum(*r.Max)})
		}
	case "text", "textarea":
		s := fmt.Sprint(v)
		length := utf8.RuneCountInString(s)
		if r.MinLength != nil && length < *r.MinLength {
			return t("form.err.minLength", i18n.Params{"label": label, "n": *r.MinLength})
		}
		if r.MaxLength != nil && length > *r.MaxLength {
			return t("form.err.maxLength", i18n.Params{"label": label, "n": *r.MaxLength})
		}
		if r.Pattern != "" {
			if re, err := regexp.Compile(r.Pattern); err == nil {
				if !re.MatchString(s) {
					return t("form.err.pattern", i18n.Params{"label": label})
				}
			}
		}
	case "multiselect", "user", "dept", "file":
		arr, _ := v.([]any)
		if r.MinItems != nil && len(arr) < *r.MinItems {
			return t("form.err.minItems", i18n.Params{"label": label, "n": *r.MinItems})
		}
		if r.MaxItems != nil && len(arr) > *r.MaxItems {
			return t("form.err.maxItems", i18n.Params{"label": label, "n": *r.MaxItems})
		}
	case "daterange":
		if arr, ok := v.([]any); ok && len(arr) == 2 && !isTruthyEmpty(arr[0]) && !isTruthyEmpty(arr[1]) {
			if fmt.Sprint(arr[0]) > fmt.Sprint(arr[1]) {
				return t("form.err.dateRangeOrder", i18n.Params{"label": label})
			}
		}
	}
	return ""
}

func formatNum(f float64) string {
	return strconv.FormatFloat(f, 'f', -1, 64)
}

// ValidateForm validates formData against schema, returning (valid, errorsMap).
func ValidateForm(schema model.FormSchema, data map[string]any, t i18n.TFunc) (bool, map[string]string) {
	errors := make(map[string]string)
	for _, field := range schema {
		if field.Type == "desc" {
			continue
		}
		var v any
		if data != nil {
			v = data[field.Key]
		}
		var empty bool
		if field.Type == "table" {
			empty = len(filledRows(field, v)) == 0
		} else {
			empty = IsEmpty(field.Type, v)
		}
		if field.Required && empty {
			errors[field.Key] = t("form.err.required", i18n.Params{"label": field.Label})
			continue
		}
		if empty {
			continue
		}
		if field.Type == "table" {
			rows, _ := v.([]any)
			for i, row := range rows {
				if isBlankRow(field.Columns, row) {
					continue
				}
				m, _ := row.(map[string]any)
				for _, col := range field.Columns {
					if col.Type == "desc" {
						continue
					}
					var cv any
					if m != nil {
						cv = m[col.Key]
					}
					ekey := fmt.Sprintf("%s[%d].%s", field.Key, i, col.Key)
					if col.Required && IsEmpty(col.Type, cv) {
						errors[ekey] = t("form.err.required", i18n.Params{"label": col.Label})
						continue
					}
					if IsEmpty(col.Type, cv) {
						continue
					}
					if e := checkRules(col, cv, t); e != "" {
						errors[ekey] = e
					}
				}
			}
			continue
		}
		if e := checkRules(field, v, t); e != "" {
			errors[field.Key] = e
		}
	}
	return len(errors) == 0, errors
}

func checkFieldDef(f model.FieldDef, seenKeys map[string]bool, inTable bool, t i18n.TFunc) string {
	if f.Key == "" || !fieldKeyRE.MatchString(f.Key) {
		return t("form.schema.badKey", i18n.Params{"key": f.Key})
	}
	if seenKeys[f.Key] {
		return t("form.schema.dupKey", i18n.Params{"key": f.Key})
	}
	seenKeys[f.Key] = true
	if !validFieldTypes[f.Type] {
		return t("form.schema.badType", i18n.Params{"key": f.Key})
	}
	if strings.TrimSpace(f.Label) == "" && f.Type != "desc" {
		return t("form.schema.noLabel", i18n.Params{"key": f.Key})
	}
	if f.Type == "select" || f.Type == "multiselect" {
		if len(f.Options) == 0 {
			lbl := f.Label
			if lbl == "" {
				lbl = f.Key
			}
			return t("form.schema.noOptions", i18n.Params{"label": lbl})
		}
	}
	if f.Type == "table" {
		if inTable {
			return t("form.schema.nestedTable")
		}
		if len(f.Columns) == 0 {
			lbl := f.Label
			if lbl == "" {
				lbl = f.Key
			}
			return t("form.schema.noColumns", i18n.Params{"label": lbl})
		}
		colKeys := make(map[string]bool)
		for _, c := range f.Columns {
			if c.Type == "table" || c.Type == "file" {
				return t("form.schema.badColType", i18n.Params{"type": c.Type})
			}
			if e := checkFieldDef(c, colKeys, true, t); e != "" {
				return e
			}
		}
	}
	return ""
}

// ValidateFormSchema validates a template's form_schema definition.
func ValidateFormSchema(schema model.FormSchema, t i18n.TFunc) string {
	seen := make(map[string]bool)
	for _, f := range schema {
		if e := checkFieldDef(f, seen, false, t); e != "" {
			return e
		}
	}
	return ""
}
