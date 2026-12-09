"""Module: @role: Tree-sitterを用いたJavaScript/TypeScript/TSXコードの構文解析、スケルトン生成、役割メタデータ抽出を担当する。"""
import tree_sitter_javascript as tsjs
import tree_sitter_typescript as tsts
from tree_sitter import Language, Parser
from typing import List, Optional, Set, Tuple
from .base_parser import BaseParser, RoleEntry, DependencyEntry

class JavascriptParser(BaseParser):
    def __init__(self, is_typescript: bool = False, is_tsx: bool = False):
        if is_tsx:
            self.language = Language(tsts.language_tsx())
        elif is_typescript:
            self.language = Language(tsts.language_typescript())
        else:
            self.language = Language(tsjs.language())
        self.parser = Parser(self.language)

    def _get_node_text(self, node, source_bytes: bytes) -> str:
        return source_bytes[node.start_byte:node.end_byte].decode('utf-8', errors='replace')

    def _get_leading_comments(self, node, source_bytes: bytes) -> str:
        # export・変数宣言・代入・フィールド宣言に付与された直前コメントを拾うためコンテナまで遡る
        target = node
        while target.parent and target.parent.type in {
            'variable_declarator', 'lexical_declaration', 'variable_declaration',
            'export_statement', 'public_field_definition', 'field_definition',
            'assignment_expression', 'expression_statement'
        }:
            target = target.parent
        prev = target.prev_sibling
        comments = []
        while prev and prev.type == 'comment':
            text = self._get_node_text(prev, source_bytes).strip()
            comments.insert(0, " ".join(text.split()))
            prev = prev.prev_sibling
        if not comments:
            return ""
        joined = " / ".join(comments)
        return joined[:120] + "..." if len(joined) > 120 else joined

    def _resolve_function_name(self, node, source_bytes: bytes) -> Optional[str]:
        if node.type in {'function_declaration', 'generator_function_declaration', 'method_definition'}:
            name_node = node.child_by_field_name('name')
            if name_node:
                return self._get_node_text(name_node, source_bytes)
            if node.parent and node.parent.type == 'export_statement':
                return "default"
            return None

        if node.type in {'arrow_function', 'function_expression', 'generator_function'}:
            parent = node.parent
            if not parent:
                return None
            if parent.type in {'variable_declarator', 'public_field_definition', 'field_definition'}:
                name_node = parent.child_by_field_name('name')
                if name_node:
                    return self._get_node_text(name_node, source_bytes)
            elif parent.type == 'assignment_expression':
                left_node = parent.child_by_field_name('left')
                if left_node:
                    left_text = self._get_node_text(left_node, source_bytes).strip()
                    if left_text:
                        return left_text
            elif parent.type == 'export_statement':
                return "default"
        return None

    def _is_iife(self, node) -> bool:
        child = node
        parent = node.parent
        while parent and parent.type == 'parenthesized_expression':
            child = parent
            parent = parent.parent
        return bool(parent and parent.type == 'call_expression' and parent.child_by_field_name('function') == child)

    def _format_signature(self, node, name: str, is_method: bool, source_bytes: bytes) -> str:
        is_async = any(child.type == 'async' for child in node.children)
        params_node = node.child_by_field_name('parameters') or node.child_by_field_name('parameter')
        if params_node:
            params_text = " ".join(self._get_node_text(params_node, source_bytes).split())
            if not params_text.startswith("("):
                params_text = f"({params_text})"
            if len(params_text) > 60:
                params_text = params_text[:57].rstrip(", ") + "...)"
        else:
            params_text = "()"
        async_prefix = "async " if is_async else ""
        if is_method:
            return f"{async_prefix}{name}{params_text}"
        return f"{async_prefix}function {name}{params_text}"

    def parse_and_process(
        self, source_code: str, rel_file_path: str, keep_functions: Set[str], only_nodes: Set[str]
    ) -> Tuple[str, List[RoleEntry], DependencyEntry]:
        source_bytes = source_code.encode('utf-8')
        tree = self.parser.parse(source_bytes)

        roles: List[RoleEntry] = []
        deps: Set[str] = set()
        replacements = []

        func_node_types = {
            'function_declaration', 'generator_function_declaration',
            'method_definition', 'arrow_function', 'function_expression', 'generator_function'
        }

        def traverse(node, current_class=None, in_function=False):
            if node.type == 'import_statement':
                source_node = node.child_by_field_name('source')
                if source_node:
                    deps.add(self._get_node_text(source_node, source_bytes).strip("'\""))

            if node.type == 'class_declaration':
                name_node = node.child_by_field_name('name')
                class_name = self._get_node_text(name_node, source_bytes) if name_node else "AnonymousClass"
                roles.append(RoleEntry(
                    file_path=rel_file_path, element_type="Class", name=class_name,
                    signature=f"class {class_name}", description=self._get_leading_comments(node, source_bytes)
                ))
                for child in node.children:
                    traverse(child, current_class=class_name, in_function=False)
                return

            if node.type in func_node_types:
                name = self._resolve_function_name(node, source_bytes)
                # トップレベルIIFEはモジュールスコープのラッパーとみなし、内部の宣言を透過探索する
                if name is None and not in_function and self._is_iife(node):
                    for child in node.children:
                        traverse(child, current_class=current_class, in_function=False)
                    return

                body_node = node.child_by_field_name('body')
                if name is None or in_function:
                    # トップレベル無名コールバックはロール対象外だがスケルトン圧縮は維持する
                    if name is None and not in_function and body_node and body_node.type == 'statement_block':
                        replacements.append((body_node.start_byte, body_node.end_byte, "{ /* ... */ }"))
                        return
                    for child in node.children:
                        traverse(child, current_class=current_class, in_function=True)
                    return

                full_name = f"{current_class}.{name}" if current_class else name
                is_method = bool(current_class)
                roles.append(RoleEntry(
                    file_path=rel_file_path, element_type="Method" if is_method else "Function",
                    name=full_name, signature=self._format_signature(node, name, is_method, source_bytes),
                    description=self._get_leading_comments(node, source_bytes)
                ))

                if full_name not in keep_functions and name not in keep_functions:
                    if body_node and body_node.type == 'statement_block':
                        # 置換対象ブロック内への再帰を避け、バイト範囲重複による破損を防止
                        replacements.append((body_node.start_byte, body_node.end_byte, "{ /* ... */ }"))
                        return

                for child in node.children:
                    traverse(child, current_class=current_class, in_function=True)
                return

            for child in node.children:
                traverse(child, current_class=current_class, in_function=in_function)

        traverse(tree.root_node)

        for start, end, text in sorted(replacements, key=lambda x: x[0], reverse=True):
            source_bytes = source_bytes[:start] + text.encode('utf-8') + source_bytes[end:]

        return source_bytes.decode('utf-8', errors='replace'), roles, DependencyEntry(file_path=rel_file_path, imported_modules=sorted(list(deps)))
