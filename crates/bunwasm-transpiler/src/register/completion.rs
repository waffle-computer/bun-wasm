//! Keep the completion of `bun -p` in the record's generator. A declaration or an empty
//! statement leaves the previous value intact. A branch takes its value from the arm run.
//! Never descend into another function or change the evaluation order of the expression.

use bun_alloc::Arena;
use bun_ast::{Ast, E, Expr, Loc, Ref, S, Stmt, StmtData, StmtOrExpr};

pub(super) fn capture(ast: &mut Ast<'_>, arena: &Arena, result: Ref) {
    let mut pass = Completion { arena, result };
    for part in ast.parts.iter_mut().rev() {
        if pass.list(part.stmts.slice_mut()) {
            break;
        }
    }
}

struct Completion<'a> {
    arena: &'a Arena,
    result: Ref,
}

impl Completion<'_> {
    fn list(&mut self, statements: &mut [Stmt]) -> bool {
        statements.iter_mut().rev().any(|stmt| self.statement(stmt))
    }

    // A break or continue before the last expression must not return the
    // previous iteration's value.
    fn iteration(&mut self, body: &mut Stmt) {
        self.statement(body);
        let target = Expr::init_identifier(self.result, Loc::EMPTY);
        let clear = Stmt::assign(target, Expr::init(E::Undefined {}, Loc::EMPTY));
        let stmts = self.arena.alloc_slice_copy(&[clear, *body]).into();
        *body = Stmt::alloc(
            S::Block {
                stmts,
                ..Default::default()
            },
            Loc::EMPTY,
        );
    }

    fn statement(&mut self, stmt: &mut Stmt) -> bool {
        // Keep the first source mapping on the original expression. The printer
        // drops a second mapping for the same location.
        let target = Expr::init_identifier(self.result, Loc::EMPTY);
        match stmt.data {
            StmtData::SExpr(expr) => {
                // A direct assignment would name an anonymous function or class.
                let mut value = expr.value;
                if value.is_anonymous_named() {
                    value = Expr::init(E::Number::new(0.0), Loc::EMPTY).join_with_comma(value);
                }
                *stmt = Stmt::assign(target, value);
            }
            StmtData::SThrow(_) => {}
            StmtData::SDirective(dir) => {
                let value =
                    Expr::allocate(self.arena, E::String::init(dir.value.slice()), stmt.loc);
                *stmt = Stmt::assign(target, value);
            }
            StmtData::SBlock(block) => return self.list(block.stmts.slice_mut()),
            StmtData::SLabel(mut label) => return self.statement(&mut label.stmt),
            StmtData::SIf(mut branch) => {
                self.statement(&mut branch.yes);
                if let Some(no) = &mut branch.no {
                    self.statement(no);
                }
            }
            StmtData::SFor(mut body) => self.iteration(&mut body.body),
            StmtData::SForOf(mut body) => self.iteration(&mut body.body),
            StmtData::SForIn(mut body) => self.iteration(&mut body.body),
            StmtData::SWhile(mut body) => self.iteration(&mut body.body),
            StmtData::SDoWhile(mut body) => self.iteration(&mut body.body),
            StmtData::STry(mut block) => {
                self.list(block.body.slice_mut());
                if let Some(catch) = &mut block.catch {
                    self.list(catch.body.slice_mut());
                }
            }
            StmtData::SSwitch(switch) => {
                for case in switch.cases.slice_mut() {
                    self.list(case.body.slice_mut());
                }
            }
            StmtData::SExportDefault(mut export) => {
                let StmtOrExpr::Expr(value) = &mut export.value else {
                    return true;
                };
                let expression = if value.is_anonymous_named() {
                    super::named_expression(self.arena, *value, stmt.loc, b"starDefault")
                } else {
                    *value
                };
                *value = Expr::assign(target, expression);
            }
            _ => return false,
        }
        true
    }
}
