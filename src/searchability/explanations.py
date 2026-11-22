"""Describe a completed verdict using one piece of its deciding evidence."""


def _short_text(value, limit=180):
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return ""
    text = " ".join(str(value).split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def _deciding_parts(item):
    yield item
    for condition in item.get("conditions", []):
        if condition["status"] == item["status"]:
            yield from _deciding_parts(condition)


def _example(part):
    proofs = part.get("evidence")
    if isinstance(proofs, list):
        for proof in proofs:
            if isinstance(proof, dict) and proof.get("quote"):
                return _short_text(proof["quote"])
    fields = part.get("input", {})
    if "left_level" in fields and "right_level" in fields:
        requested = _short_text(fields["left"].get("value"), 64)
        recorded = _short_text(fields["right"].get("value"), 64)
        if requested and recorded:
            if fields["left_level"] != fields["right_level"]:
                return f"Requested {requested} ({fields['left_level']}) · Record {recorded} ({fields['right_level']})"
            return f"Requested {requested} · Record {recorded}"
    if target := _short_text(fields.get("target")):
        predicate = _short_text(fields.get("predicate"), 60)
        return f"{predicate} · {target}" if predicate else target
    for value in (fields.get("name"), fields.get("value"), fields.get("label"),
                  part.get("label"), part.get("place"), part.get("role"), part.get("type"),
                  part.get("declared"), fields.get("mime"), fields.get("format"), part.get("sourceUrl")):
        if text := _short_text(value):
            return text
    return ""


def _specific_reason(check_id, part):
    # Only validated semantic findings carry a reason.
    if part.get("reason"):
        return _short_text(part["reason"], 320)
    status = part["status"]
    fields = part.get("input", {})
    if status == "PASS" and part.get("formatEvidence"):
        source = part["formatEvidence"][0]
        value = _short_text(source["value"])
        if source["source"] == "filename":
            return f"The .{value} filename extension identifies the file format."
        return f"The file entry declares its format as {value}."
    if status == "FAIL":
        if check_id == "G2.1" and "normalized" in part:
            return "The supplied title is a placeholder." if part["normalized"] else "The title field contains no usable text."
        if fields.get("label_comparison"):
            return "The supplied subject label does not match any label listed for its vocabulary entry."
        if check_id == "G5.3" and "formatEvidence" in part:
            return "A listed file has no usable format declaration, media type or recognised filename extension."
        if fields.get("linked") is False:
            return {
                "G6.3": "The identifier is missing a link to a named person or organisation.",
                "G6.4": "The record does not link this institution to producing or publishing the data.",
                "G7.2": "The record does not say which object or population this variable describes.",
                "G8.1": "The record does not say which data this method or instrument affected.",
                "G9.1": "The entry does not establish a relationship between this dataset and another object.",
            }.get(check_id)
        if part.get("httpStatus") in {404, 410}:
            return "The linked entry could not be found at its published address."
    if status == "UNSURE":
        if "sourceUrl" in part:
            return "The external service did not return enough information to verify the linked entry."
        if "registryNames" in part:
            return "The name in the record could not be matched to a name in the registry."
        if fields.get("label_comparison"):
            return "The vocabulary supplied too little label or language information to verify this subject."
        if "left_level" in fields:
            return "The identifiers or their version information could not be compared reliably."
        if check_id == "G9.3":
            return "The meaning or direction of a declared relationship could not be verified."
        if check_id == "G5.3" and "declared" in part:
            return "The declared file format could not be recognised."
        if "canonical" in part:
            return "The checker could not verify the identifier scheme used by this entry."
        # A missing prerequisite, such as the comparison title, has a direct reason.
        if part.keys() == {"status", "message"}:
            return part["message"]
    return None


def _incomplete_reason(check_id, steps):
    for step in steps:
        if step["operation"] == "READ" and isinstance(step["output"], dict):
            if step["output"].get("mapped") is False:
                return "The checker could not locate the relevant fields in this repository’s metadata."
            if step["input"].get("source") == "artifact:G9.1" and not step["output"]["complete"]:
                return "The list of related objects could not be fully verified."
        if step["operation"] == "LLM" and step["executed"]:
            output = step["output"]
            if not isinstance(output, dict) or output.get("error"):
                return "The text assessment was unavailable, so the check could not reach a conclusion."
            if output.get("coverage") != "complete":
                return "The text assessment covered only part of the available evidence."
        if step["operation"] == "VALIDATE" and step["input"]["rule"] == "llm_evidence" and not step["output"]["complete"]:
            return "The text assessment did not supply verifiable evidence for every item."
    if check_id == "G5.3":
        return "The repository did not supply a complete file list, so the format of every data file could not be verified."
    return "The available evidence was insufficient to verify this check."


def explain_result(definition, status, items, quantifier, steps):
    wording = definition["display"]
    if status == "NOT_APPLICABLE":
        return {"summary": wording["empty"]}
    if status == "FAIL" and not items:
        return {"summary": wording.get("empty", wording["failed"])}

    item = next((item for item in items if isinstance(item, dict) and item["status"] == status), None)
    parts = list(_deciding_parts(item)) if item else []
    # A single witness explains ANY passing or ALL failing. Otherwise retain the
    # catalogue's statement about all items and use the selected item as an example.
    one_witness_passes = status == "PASS" and quantifier in {"ANY", "OR"}
    one_violation_fails = status == "FAIL" and quantifier in {"ALL", "AND"}
    reason = None
    example_parts = parts
    if status == "UNSURE" or len(items) == 1 or one_witness_passes or one_violation_fails:
        for part in parts:
            reason = _specific_reason(definition["id"], part)
            if reason:
                example_parts = [part]
                break
    example = next((text for part in example_parts if (text := _example(part))), None)
    if (status == "PASS" and example and not reason and "passedWithValue" in wording
            and (one_witness_passes or len(items) == 1)):
        return {"summary": wording["passedWithValue"].format(value=example)}
    if status == "UNSURE":
        summary = reason or _incomplete_reason(definition["id"], steps)
    else:
        summary = reason or wording["passed" if status == "PASS" else "failed"]
    explanation = {"summary": summary}
    if example:
        explanation["example"] = example
    return explanation
