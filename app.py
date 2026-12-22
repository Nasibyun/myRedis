#!/usr/bin/env python3
"""
Flask Web Application for Semantic Code Clone Detection
========================================================
Provides a REST API backend for the web interface.
"""

import sys
import json
import logging
from pathlib import Path
from typing import Optional, Dict, Any

from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS

# Make sure src is on the path
sys.path.insert(0, str(Path(__file__).parent))

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)

app = Flask(__name__, static_folder="web_ui", static_url_path="")
CORS(app)

# ---------------------------------------------------------------------------
# Global detector (lazy-loaded)
# ---------------------------------------------------------------------------

_detector = None
_config = None
_model_status = {"loaded": False, "error": None, "message": "Not loaded yet"}


def get_config():
    global _config
    if _config is None:
        from src.utils import load_config
        config_path = Path(__file__).parent / "configs" / "config.yaml"
        _config = load_config(str(config_path))
    return _config


def get_detector():
    global _detector, _model_status

    if _detector is not None:
        return _detector

    checkpoint_path = Path(__file__).parent / "checkpoints" / "best_model.pt"
    if not checkpoint_path.exists():
        _model_status = {
            "loaded": False,
            "error": "no_checkpoint",
            "message": (
                "No trained model found at checkpoints/best_model.pt. "
                "The system will use heuristic analysis instead."
            ),
        }
        return None

    try:
        from scripts.inference import CloneDetector
        config = get_config()
        _detector = CloneDetector.from_checkpoint(str(checkpoint_path), config)
        default_threshold = float(config.get("inference", {}).get("threshold", 0.50))
        if _detector.threshold >= 0.90:
            logger.warning(
                f"Checkpoint optimal_threshold ({_detector.threshold:.4f}) >= 0.90; "
                f"falling back to {default_threshold:.4f}"
            )
            _detector.threshold = default_threshold
        _model_status = {"loaded": True, "error": None, "message": "Model loaded successfully"}
        logger.info("CloneDetector loaded successfully.")
    except Exception as e:
        logger.error(f"Failed to load model: {e}")
        _model_status = {
            "loaded": False,
            "error": str(e),
            "message": f"Failed to load model: {e}",
        }

    return _detector


def heuristic_similarity(code1: str, code2: str) -> Dict[str, Any]:
    """
    Lightweight heuristic similarity when no trained model is available.
    Uses token overlap, structural similarity, and length ratio.
    """
    import re

    def tokenize(code):
        tokens = re.findall(r'[a-zA-Z_]\w*|\d+|[{}();,=<>!+\-*/&|^~%]', code)
        return [t.lower() for t in tokens]

    def remove_comments(code):
        code = re.sub(r'//[^\n]*', '', code)
        code = re.sub(r'/\*.*?\*/', '', code, flags=re.DOTALL)
        return code

    c1 = remove_comments(code1)
    c2 = remove_comments(code2)

    tokens1 = set(tokenize(c1))
    tokens2 = set(tokenize(c2))

    if not tokens1 or not tokens2:
        return {"similarity": 0.0, "is_clone": False, "method": "heuristic"}

    # Jaccard similarity
    intersection = tokens1 & tokens2
    union = tokens1 | tokens2
    jaccard = len(intersection) / len(union)

    # Length ratio
    len1, len2 = len(c1.split()), len(c2.split())
    len_ratio = min(len1, len2) / max(len1, len2) if max(len1, len2) > 0 else 0

    # Structural keyword similarity
    keywords = {'if', 'for', 'while', 'return', 'class', 'void', 'int', 'string',
                'try', 'catch', 'throw', 'new', 'import', 'public', 'private', 'static'}
    kw1 = {t for t in tokenize(c1) if t in keywords}
    kw2 = {t for t in tokenize(c2) if t in keywords}
    kw_sim = len(kw1 & kw2) / len(kw1 | kw2) if (kw1 | kw2) else 0

    # Combined score
    score = 0.5 * jaccard + 0.2 * len_ratio + 0.3 * kw_sim
    score = min(1.0, score)

    return {
        "similarity": round(score, 4),
        "is_clone": score >= 0.5,
        "method": "heuristic",
        "breakdown": {
            "token_overlap": round(jaccard, 4),
            "length_ratio": round(len_ratio, 4),
            "keyword_similarity": round(kw_sim, 4),
        },
    }


def exact_clone_type(code1: str, code2: str) -> Optional[str]:
    """
    Rule-based check for the clone types that need no model.

    "T1": same tokens once comments and whitespace are ignored.
    "T2": same tokens after consistently renaming identifiers and
          replacing literals.
    None: neither, so only the model can judge.
    """
    from src.preprocessing import CodePreprocessor, IdentifierNormalizer

    preprocessor = CodePreprocessor({})
    normalizer = IdentifierNormalizer()
    t1 = preprocessor.tokenize(preprocessor.preprocess(code1))
    t2 = preprocessor.tokenize(preprocessor.preprocess(code2))

    if not t1 or not t2:
        return None
    if t1 == t2:
        return "T1"

    def canonical(tokens):
        names, out = {}, []
        for token in tokens:
            kind = normalizer.normalize_token(token)
            if kind in ("<ID>", "<TYPE>"):
                out.append(f"{kind}{names.setdefault(token, len(names))}")
            else:
                out.append(kind)
        return out

    return "T2" if canonical(t1) == canonical(t2) else None


def statement_similarity(code1: str, code2: str) -> float:
    """
    Share of statements two snippets have in common (0 to 1), ignoring
    formatting, comments, identifier names and literal values.
    """
    from difflib import SequenceMatcher
    from src.preprocessing import CodePreprocessor, IdentifierNormalizer

    preprocessor = CodePreprocessor({})
    normalizer = IdentifierNormalizer()

    def statements(code):
        out, current = [], []
        depth = 0  # keeps the semicolons inside for(...) together
        for token in preprocessor.tokenize(preprocessor.preprocess(code)):
            depth += {"(": 1, ")": -1}.get(token, 0)
            if token in ("{", "}", ";") and depth <= 0:
                if current:
                    out.append(" ".join(current))
                current = []
            else:
                current.append(normalizer.normalize_token(token))
        if current:
            out.append(" ".join(current))
        return out

    a, b = statements(code1), statements(code2)
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a, b, autojunk=False).ratio()


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.route("/api/status", methods=["GET"])
def status():
    """Check model and server status."""
    # Try loading on first status request
    get_detector()
    return jsonify({
        "server": "running",
        "model": _model_status,
        "checkpoint_exists": (Path(__file__).parent / "checkpoints" / "best_model.pt").exists(),
    })


@app.route("/api/detect", methods=["POST"])
def detect():
    """
    Main endpoint: compare two code snippets.

    Request body (JSON):
        {
            "code1": "...",
            "code2": "..."
        }

    Response (JSON):
        {
            "similarity": 0.87,
            "is_clone": true,
            "threshold": 0.5,
            "confidence": "high",
            "method": "neural" | "heuristic",
            "reasoning": {...}
        }
    """
    data = request.get_json(force=True)
    code1 = (data.get("code1") or "").strip()
    code2 = (data.get("code2") or "").strip()

    if not code1:
        return jsonify({"error": "code1 is required"}), 400
    if not code2:
        return jsonify({"error": "code2 is required"}), 400

    detector = get_detector()

    try:
        if detector is not None:
            # Use neural model
            similarity, _ = detector.detect(code1, code2)
            similarity = min(1.0, max(-1.0, float(similarity)))
            threshold = float(detector.threshold)
            if threshold >= 0.90:
                threshold = 0.50
            is_clone = bool(similarity >= threshold)
            confidence_gap = abs(similarity - threshold)
            confidence = (
                "very high" if confidence_gap > 0.3
                else "high" if confidence_gap > 0.15
                else "medium" if confidence_gap > 0.05
                else "low"
            )
            result = {
                "similarity": round(float(similarity), 4),
                "is_clone": bool(is_clone),
                "threshold": round(float(threshold), 4),
                "confidence": confidence,
                "method": "neural",
                "model": "CodeBERT + Siamese Network",
                "reasoning": {
                    "description": (
                        "The Siamese neural network (CodeBERT backbone) encoded both "
                        "code snippets into 256-dimensional semantic embeddings and "
                        "computed cosine similarity."
                    ),
                    "steps": [
                        "Comment removal & whitespace normalization",
                        "Input preparation as configured at training time",
                        "CodeBERT tokenization",
                        "Siamese forward pass → 256-dim L2-normalized embeddings",
                        "Cosine similarity computation",
                        f"Threshold comparison ({threshold:.4f})",
                    ],
                },
            }
        else:
            # Fallback to heuristic
            hresult = heuristic_similarity(code1, code2)
            similarity = hresult["similarity"]
            is_clone = hresult["is_clone"]
            confidence_gap = abs(similarity - 0.5)
            confidence = (
                "high" if confidence_gap > 0.2
                else "medium" if confidence_gap > 0.1
                else "low"
            )
            result = {
                "similarity": similarity,
                "is_clone": is_clone,
                "threshold": 0.5,
                "confidence": confidence,
                "method": "heuristic",
                "model": "Heuristic (no trained model found)",
                "reasoning": {
                    "description": (
                        "No trained model checkpoint was found. "
                        "Using lightweight heuristic analysis based on "
                        "token overlap, structural similarity, and keyword matching."
                    ),
                    "steps": [
                        "Comment removal",
                        "Java token extraction",
                        "Jaccard token similarity (50% weight)",
                        "Code length ratio (20% weight)",
                        "Java keyword overlap (30% weight)",
                    ],
                    "breakdown": hresult.get("breakdown", {}),
                },
                "warning": _model_status.get("message"),
            }

        # T1/T2 are decided by comparing tokens. For other pairs the model
        # decides clone or not, and statement overlap only estimates T3 vs T4.
        exact = exact_clone_type(code1, code2)
        if exact:
            result["is_clone"] = True
            result["confidence"] = "very high"
            result["clone_type"] = {
                "T1": "T1: exact clone",
                "T2": "T2: renamed clone",
            }[exact]
        elif result["is_clone"]:
            overlap = statement_similarity(code1, code2)
            label = "T3: near-miss" if overlap >= 0.5 else "T4: semantic"
            result["clone_type"] = f"Likely {label} ({overlap:.0%} statement overlap)"
        else:
            result["clone_type"] = "Not a clone"

        return jsonify(result)

    except Exception as e:
        logger.exception("Detection error")
        return jsonify({"error": "Detection failed. See server logs."}), 500


@app.route("/api/preprocess", methods=["POST"])
def preprocess():
    """Show the preprocessed form of submitted code."""
    data = request.get_json(force=True)
    code = (data.get("code") or "").strip()
    if not code:
        return jsonify({"error": "code is required"}), 400

    try:
        config = get_config()
        from src.preprocessing import CodePreprocessor
        preprocessor = CodePreprocessor(config)
        processed = preprocessor.preprocess_for_model(code)
        stats = preprocessor.get_stats(code)
        return jsonify({"processed": processed, "stats": stats})
    except Exception as e:
        logger.error(f"Preprocessing error: {e}")
        return jsonify({"error": str(e)}), 500


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Semantic Clone Detection Web Server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=5050)
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()

    logger.info(f"Starting server at http://localhost:{args.port}")
    # Warm up the detector
    get_detector()

    app.run(host=args.host, port=args.port, debug=args.debug)
