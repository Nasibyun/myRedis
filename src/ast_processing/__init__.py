"""
AST Processing Module
======================
Generates Abstract Syntax Trees for Java source code using Tree-Sitter
or javalang, then linearizes them into token sequences for embedding.

Supports two backends:
  - tree-sitter: Fast, robust, handles partial/incomplete code
  - javalang:    Pure Python, full Java grammar, rich node types
"""

import re
import logging
from abc import ABC, abstractmethod
from typing import List, Optional, Tuple, Dict, Any
from dataclasses import dataclass

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# AST Node representation
# ---------------------------------------------------------------------------

@dataclass
class ASTNode:
    """Unified AST node representation."""
    node_type: str
    value: Optional[str] = None
    children: List["ASTNode"] = None

    def __post_init__(self):
        if self.children is None:
            self.children = []

    def is_leaf(self) -> bool:
        return len(self.children) == 0

    def depth(self) -> int:
        if self.is_leaf():
            return 0
        return 1 + max(c.depth() for c in self.children)

    def node_count(self) -> int:
        return 1 + sum(c.node_count() for c in self.children)


# ---------------------------------------------------------------------------
# Abstract base parser
# ---------------------------------------------------------------------------

class BaseASTParser(ABC):
    """Abstract base class for AST parsers."""

    @abstractmethod
    def parse(self, source_code: str) -> Optional[ASTNode]:
        """Parse source code into an ASTNode tree."""
        ...

    @abstractmethod
    def is_available(self) -> bool:
        """Check if this parser backend is available."""
        ...


# ---------------------------------------------------------------------------
# Tree-Sitter Parser
# ---------------------------------------------------------------------------

class TreeSitterParser(BaseASTParser):
    """
    Parser backend using Tree-Sitter.

    Tree-Sitter produces concrete syntax trees; we filter to
    AST-relevant nodes by skipping punctuation/whitespace.
    """

    # Token leaf node types
    LEAF_NODE_TYPES = {
        "identifier", "decimal_integer_literal", "hex_integer_literal",
        "floating_point_literal", "character_literal", "string_literal",
        "true", "false", "null_literal",
        "this", "super",
        "boolean_type", "void_type", "integral_type", "floating_point_type",
        "type_identifier",
    }

    def __init__(self):
        self._parser = None
        self._init_parser()

    def _init_parser(self):
        """Initialize Tree-Sitter with the tree-sitter-java grammar package."""
        try:
            import tree_sitter_java
            from tree_sitter import Language, Parser

            self._parser = Parser(Language(tree_sitter_java.language()))
            logger.info("Tree-Sitter Java parser initialized")
        except ImportError:
            logger.warning("Install with: pip install tree-sitter tree-sitter-java")
        except Exception as e:
            logger.warning(f"Failed to initialize Tree-Sitter: {e}")

    def is_available(self) -> bool:
        return self._parser is not None

    def parse(self, source_code: str) -> Optional[ASTNode]:
        """Parse Java source code using Tree-Sitter."""
        if not self.is_available():
            return None

        try:
            tree = self._parser.parse(bytes(source_code, "utf-8"))
            return self._convert_node(tree.root_node)
        except Exception as e:
            logger.debug(f"Tree-Sitter parse error: {e}")
            return None

    def _convert_node(self, ts_node) -> ASTNode:
        """Recursively convert Tree-Sitter node to ASTNode."""
        node_type = ts_node.type

        # Extract value for leaf nodes
        value = None
        if ts_node.child_count == 0 or node_type in self.LEAF_NODE_TYPES:
            # .text is byte-accurate, so non-ASCII source is sliced correctly
            value = ts_node.text.decode("utf-8", errors="replace")

        ast_node = ASTNode(
            node_type=node_type,
            value=value,
            children=[]
        )

        if value is not None:
            return ast_node

        # Recurse into children (skip punctuation/comments)
        for child in ts_node.children:
            if child.type not in {";", ",", "(", ")", "{", "}", "[", "]", ".", ":",
                                  "line_comment", "block_comment"}:
                ast_node.children.append(
                    self._convert_node(child)
                )

        return ast_node


# ---------------------------------------------------------------------------
# Javalang Parser
# ---------------------------------------------------------------------------

class JavalangParser(BaseASTParser):
    """
    Parser backend using javalang (pure Python Java parser).

    Provides richer semantic node types compared to Tree-Sitter,
    but may fail on some edge cases.
    """

    # Mapping from javalang node class names to standardized types
    NODE_TYPE_MAP = {
        "MethodDeclaration": "METHOD",
        "ConstructorDeclaration": "CONSTRUCTOR",
        "ClassDeclaration": "CLASS",
        "InterfaceDeclaration": "INTERFACE",
        "BlockStatement": "BLOCK",
        "StatementExpression": "EXPR_STMT",
        "LocalVariableDeclaration": "VAR_DECL",
        "ReturnStatement": "RETURN",
        "IfStatement": "IF",
        "WhileStatement": "WHILE",
        "ForStatement": "FOR",
        "EnhancedForStatement": "FOR_EACH",
        "TryStatement": "TRY",
        "CatchClause": "CATCH",
        "MethodInvocation": "METHOD_CALL",
        "ClassCreator": "NEW",
        "Assignment": "ASSIGN",
        "BinaryOperation": "BINARY_OP",
        "MemberReference": "MEMBER_REF",
        "Literal": "LITERAL",
        "ReferenceType": "REF_TYPE",
        "BasicType": "BASIC_TYPE",
        "FormalParameter": "PARAM",
        "VariableDeclarator": "VAR_DECL",
        "Cast": "CAST",
        "ArraySelector": "ARRAY_ACCESS",
        "TernaryExpression": "TERNARY",
        "LambdaExpression": "LAMBDA",
    }

    def __init__(self):
        self._javalang = None
        self._init()

    def _init(self):
        try:
            import javalang
            self._javalang = javalang
            logger.info("javalang parser initialized")
        except ImportError:
            logger.warning("javalang not installed. Install with: pip install javalang")

    def is_available(self) -> bool:
        return self._javalang is not None

    def parse(self, source_code: str) -> Optional[ASTNode]:
        """
        Parse Java source code using javalang.

        Wraps methods in a class if needed for valid parsing.
        """
        if not self.is_available():
            return None

        # Try parsing as-is first, then wrapped in class
        for code in [source_code, self._wrap_in_class(source_code)]:
            try:
                tree = self._javalang.parse.parse(code)
                return self._convert_node(tree)
            except Exception:
                continue

        logger.debug("javalang failed to parse code")
        return None

    @staticmethod
    def _wrap_in_class(code: str) -> str:
        return f"public class Wrapper {{\n{code}\n}}"

    def _convert_node(self, jl_node) -> ASTNode:
        """Convert a javalang node, visiting each child exactly once."""
        node_class = type(jl_node).__name__
        node_type = self.NODE_TYPE_MAP.get(node_class, node_class.upper())

        # Extract value for terminal nodes
        value = None
        for attr in ("value", "member", "name"):
            candidate = getattr(jl_node, attr, None)
            if isinstance(candidate, str):
                value = candidate
                break

        ast_node = ASTNode(node_type=node_type, value=value)

        # jl_node.children holds the fields in grammar order (some are lists)
        stack = list(reversed(jl_node.children))
        while stack:
            item = stack.pop()
            if isinstance(item, (list, tuple)):
                stack.extend(reversed(item))
            elif isinstance(item, self._javalang.ast.Node):
                ast_node.children.append(self._convert_node(item))

        return ast_node


# ---------------------------------------------------------------------------
# AST Linearizer
# ---------------------------------------------------------------------------

class ASTLinearizer:
    """
    Linearizes an AST into a flat sequence of tokens for model input.

    Supports multiple traversal strategies and token formatting.
    """

    def __init__(
        self,
        traversal: str = "preorder",
        include_node_types: bool = True,
        include_values: bool = True,
        max_tokens: int = 512,
    ):
        assert traversal in {"preorder", "postorder", "bfs"}
        self.traversal = traversal
        self.include_node_types = include_node_types
        self.include_values = include_values
        self.max_tokens = max_tokens

    def linearize(self, root: ASTNode) -> List[str]:
        """Convert AST tree to token sequence."""
        if self.traversal == "preorder":
            tokens = self._preorder(root)
        elif self.traversal == "postorder":
            tokens = self._postorder(root)
        else:  # bfs
            tokens = self._bfs(root)

        return tokens[:self.max_tokens]

    def _preorder(self, node: ASTNode) -> List[str]:
        tokens = []
        stack = [node]
        while stack:
            current = stack.pop()
            tokens.extend(self._node_tokens(current))
            # Push children in reverse to process left-to-right
            for child in reversed(current.children):
                stack.append(child)
        return tokens

    def _postorder(self, node: ASTNode) -> List[str]:
        tokens = []

        def _traverse(n: ASTNode):
            for child in n.children:
                _traverse(child)
            tokens.extend(self._node_tokens(n))

        _traverse(node)
        return tokens

    def _bfs(self, root: ASTNode) -> List[str]:
        from collections import deque
        tokens = []
        queue = deque([root])
        while queue:
            node = queue.popleft()
            tokens.extend(self._node_tokens(node))
            queue.extend(node.children)
        return tokens

    def _node_tokens(self, node: ASTNode) -> List[str]:
        """Generate token(s) for a single AST node."""
        tokens = []

        if self.include_node_types:
            tokens.append(f"[{node.node_type}]")

        if self.include_values and node.value is not None:
            # Clean the value
            val = node.value.strip()
            if val:
                tokens.append(val)

        return tokens

    def linearize_to_string(self, root: ASTNode) -> str:
        """Convert AST to space-separated token string."""
        return " ".join(self.linearize(root))


# ---------------------------------------------------------------------------
# AST Processor (orchestrator)
# ---------------------------------------------------------------------------

class ASTProcessor:
    """
    High-level orchestrator for AST generation and linearization.

    Tries Tree-Sitter first, falls back to javalang.
    """

    def __init__(self, config: Dict):
        ast_config = config.get("ast", {})
        parser_type = ast_config.get("parser", "tree-sitter")

        self.traversal = ast_config.get("traversal", "preorder")
        self.include_node_types = ast_config.get("include_node_types", True)
        self.include_values = ast_config.get("include_values", True)
        self.max_tokens = ast_config.get("max_token_length", 512)

        # Initialize parsers with fallback
        self.primary_parser: Optional[BaseASTParser] = None
        self.fallback_parser: Optional[BaseASTParser] = None

        ts_parser = TreeSitterParser()
        jl_parser = JavalangParser()

        if parser_type == "tree-sitter":
            self.primary_parser = ts_parser if ts_parser.is_available() else jl_parser
            self.fallback_parser = jl_parser if ts_parser.is_available() else None
        else:
            self.primary_parser = jl_parser if jl_parser.is_available() else ts_parser
            self.fallback_parser = ts_parser if jl_parser.is_available() else None

        self.linearizer = ASTLinearizer(
            traversal=self.traversal,
            include_node_types=self.include_node_types,
            include_values=self.include_values,
            max_tokens=self.max_tokens,
        )

        logger.info(
            f"AST Processor initialized: primary={type(self.primary_parser).__name__}, "
            f"fallback={type(self.fallback_parser).__name__ if self.fallback_parser else 'None'}"
        )

    def process(self, source_code: str) -> Tuple[Optional[ASTNode], List[str]]:
        """
        Parse source code and return (AST, token_sequence).

        Returns:
            (ast_root, token_list) - ast_root may be None if parsing failed
        """
        # Try primary parser
        ast_root = None
        if self.primary_parser:
            ast_root = self.primary_parser.parse(source_code)

        # Fall back to secondary parser
        if ast_root is None and self.fallback_parser:
            ast_root = self.fallback_parser.parse(source_code)

        # If both fail, tokenize raw source
        if ast_root is None:
            logger.debug("Both parsers failed; falling back to simple tokenization")
            tokens = self._simple_tokenize(source_code)
            return None, tokens

        tokens = self.linearizer.linearize(ast_root)
        return ast_root, tokens

    def get_token_string(self, source_code: str) -> str:
        """Convenience: get linearized AST as a string."""
        _, tokens = self.process(source_code)
        return " ".join(tokens)

    @staticmethod
    def _simple_tokenize(source_code: str) -> List[str]:
        """Simple regex-based tokenization as last resort."""
        # Remove comments
        code = re.sub(r"//[^\n]*", "", source_code)
        code = re.sub(r"/\*.*?\*/", "", code, flags=re.DOTALL)
        # Split on whitespace and punctuation
        tokens = re.findall(r"\w+|[^\w\s]", code)
        return [t for t in tokens if t.strip()]

    def get_statistics(self, source_code: str) -> Dict:
        """Return AST statistics for a method."""
        ast_root, tokens = self.process(source_code)
        stats = {
            "token_count": len(tokens),
            "parse_success": ast_root is not None,
        }
        if ast_root:
            stats["ast_depth"] = ast_root.depth()
            stats["ast_node_count"] = ast_root.node_count()
        return stats
