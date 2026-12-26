//! Safe, side-effect free expression language used by `.msframe` templates.
//!
//! Grammar:
//!   expr   := term (('+' | '-') term)*
//!   term   := unary (('*' | '/') unary)*
//!   unary  := ('+' | '-') unary | primary
//!   primary:= NUMBER | IDENT '(' args ')' | IDENT | '(' expr ')'
//!   args   := expr (',' expr)*
//!
//! Only numeric values, variables and the whitelisted functions `min`, `max`,
//! `round`, `floor`, `ceil` and `clamp` are available. There are no strings,
//! conditionals, assignments or external accesses.

use std::collections::BTreeSet;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Error)]
pub enum ExprError {
    #[error("表达式语法错误：{0}")]
    Syntax(String),
    #[error("未知变量：{0}")]
    UnknownVariable(String),
    #[error("变量循环依赖：{0}")]
    Cycle(String),
    #[error("表达式计算失败：{0}")]
    Math(String),
}

#[derive(Debug, Clone)]
pub enum Expr {
    Number(f64),
    Var(String),
    Neg(Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}

#[derive(Debug, Clone, Copy)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    LParen,
    RParen,
    Comma,
}

fn tokenize(src: &str) -> Result<Vec<Token>, ExprError> {
    let mut out = Vec::new();
    let bytes = src.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let c = bytes[i] as char;
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit()
            || (c == '.' && i + 1 < bytes.len() && (bytes[i + 1] as char).is_ascii_digit())
        {
            let start = i;
            let mut seen_dot = false;
            while i < bytes.len() {
                let ch = bytes[i] as char;
                if ch.is_ascii_digit() {
                    i += 1;
                } else if ch == '.' && !seen_dot {
                    seen_dot = true;
                    i += 1;
                } else {
                    break;
                }
            }
            // Scientific notation (1e-3) is accepted, though templates rarely need it.
            if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
                let save = i;
                i += 1;
                if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                    i += 1;
                }
                let exp_start = i;
                while i < bytes.len() && (bytes[i] as char).is_ascii_digit() {
                    i += 1;
                }
                if i == exp_start {
                    i = save;
                }
            }
            let text = &src[start..i];
            let n: f64 = text
                .parse()
                .map_err(|_| ExprError::Syntax(format!("无效数字 `{text}`")))?;
            if !n.is_finite() {
                return Err(ExprError::Syntax(format!("数字超出范围 `{text}`")));
            }
            out.push(Token::Number(n));
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < bytes.len() {
                let ch = bytes[i] as char;
                if ch.is_ascii_alphanumeric() || ch == '_' {
                    i += 1;
                } else {
                    break;
                }
            }
            out.push(Token::Ident(src[start..i].to_string()));
            continue;
        }
        let tok = match c {
            '+' => Token::Plus,
            '-' => Token::Minus,
            '*' => Token::Star,
            '/' => Token::Slash,
            '(' => Token::LParen,
            ')' => Token::RParen,
            ',' => Token::Comma,
            _ => return Err(ExprError::Syntax(format!("不支持的字符 `{c}`"))),
        };
        out.push(tok);
        i += 1;
    }
    Ok(out)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }
    fn next(&mut self) -> Option<Token> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }
    fn parse_expr(&mut self) -> Result<Expr, ExprError> {
        let mut left = self.parse_term()?;
        loop {
            match self.peek() {
                Some(Token::Plus) => {
                    self.next();
                    let right = self.parse_term()?;
                    left = Expr::Binary(BinOp::Add, Box::new(left), Box::new(right));
                }
                Some(Token::Minus) => {
                    self.next();
                    let right = self.parse_term()?;
                    left = Expr::Binary(BinOp::Sub, Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }
    fn parse_term(&mut self) -> Result<Expr, ExprError> {
        let mut left = self.parse_unary()?;
        loop {
            match self.peek() {
                Some(Token::Star) => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = Expr::Binary(BinOp::Mul, Box::new(left), Box::new(right));
                }
                Some(Token::Slash) => {
                    self.next();
                    let right = self.parse_unary()?;
                    left = Expr::Binary(BinOp::Div, Box::new(left), Box::new(right));
                }
                _ => break,
            }
        }
        Ok(left)
    }
    fn parse_unary(&mut self) -> Result<Expr, ExprError> {
        match self.peek() {
            Some(Token::Minus) => {
                self.next();
                Ok(Expr::Neg(Box::new(self.parse_unary()?)))
            }
            Some(Token::Plus) => {
                self.next();
                self.parse_unary()
            }
            _ => self.parse_primary(),
        }
    }
    fn parse_primary(&mut self) -> Result<Expr, ExprError> {
        match self.next() {
            Some(Token::Number(n)) => Ok(Expr::Number(n)),
            Some(Token::Ident(name)) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next();
                    let mut args = Vec::new();
                    if matches!(self.peek(), Some(Token::RParen)) {
                        self.next();
                    } else {
                        loop {
                            args.push(self.parse_expr()?);
                            match self.next() {
                                Some(Token::Comma) => continue,
                                Some(Token::RParen) => break,
                                _ => {
                                    return Err(ExprError::Syntax(format!(
                                        "函数 `{name}` 参数列表未闭合"
                                    )))
                                }
                            }
                        }
                    }
                    let arity_ok = match name.as_str() {
                        "min" | "max" => args.len() >= 2,
                        "round" | "floor" | "ceil" => args.len() == 1,
                        "clamp" => args.len() == 3,
                        _ => return Err(ExprError::Syntax(format!("不支持的函数 `{name}`"))),
                    };
                    if !arity_ok {
                        return Err(ExprError::Syntax(format!("函数 `{name}` 参数数量不正确")));
                    }
                    Ok(Expr::Call(name, args))
                } else {
                    Ok(Expr::Var(name))
                }
            }
            Some(Token::LParen) => {
                let inner = self.parse_expr()?;
                match self.next() {
                    Some(Token::RParen) => Ok(inner),
                    _ => Err(ExprError::Syntax("括号未闭合".into())),
                }
            }
            Some(other) => Err(ExprError::Syntax(format!("意外的记号 {other:?}"))),
            None => Err(ExprError::Syntax("表达式不完整".into())),
        }
    }
}

pub fn parse(src: &str) -> Result<Expr, ExprError> {
    let tokens = tokenize(src)?;
    if tokens.is_empty() {
        return Err(ExprError::Syntax("表达式为空".into()));
    }
    let mut parser = Parser { tokens, pos: 0 };
    let expr = parser.parse_expr()?;
    if parser.pos != parser.tokens.len() {
        return Err(ExprError::Syntax("表达式末尾存在多余内容".into()));
    }
    Ok(expr)
}

impl Expr {
    /// Evaluate using a resolver for variable names. All arithmetic is checked
    /// for division by zero and non-finite intermediate results.
    pub fn eval<F>(&self, resolve: &mut F) -> Result<f64, ExprError>
    where
        F: FnMut(&str) -> Result<f64, ExprError>,
    {
        let value = match self {
            Expr::Number(n) => *n,
            Expr::Var(name) => resolve(name)?,
            Expr::Neg(inner) => -inner.eval(resolve)?,
            Expr::Binary(op, a, b) => {
                let a = a.eval(resolve)?;
                let b = b.eval(resolve)?;
                match op {
                    BinOp::Add => a + b,
                    BinOp::Sub => a - b,
                    BinOp::Mul => a * b,
                    BinOp::Div => {
                        if b == 0.0 {
                            return Err(ExprError::Math("不能除以 0".into()));
                        }
                        a / b
                    }
                }
            }
            Expr::Call(name, args) => {
                let mut vals = Vec::with_capacity(args.len());
                for a in args {
                    vals.push(a.eval(resolve)?);
                }
                match name.as_str() {
                    "min" => vals.iter().copied().fold(f64::INFINITY, f64::min),
                    "max" => vals.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    "round" => vals[0].round(),
                    "floor" => vals[0].floor(),
                    "ceil" => vals[0].ceil(),
                    "clamp" => vals[0].clamp(vals[1].min(vals[2]), vals[2].max(vals[1])),
                    _ => return Err(ExprError::Syntax(format!("不支持的函数 `{name}`"))),
                }
            }
        };
        if !value.is_finite() {
            return Err(ExprError::Math("结果不是有限数值".into()));
        }
        Ok(value)
    }

    pub fn collect_vars(&self, out: &mut BTreeSet<String>) {
        match self {
            Expr::Number(_) => {}
            Expr::Var(name) => {
                out.insert(name.clone());
            }
            Expr::Neg(inner) => inner.collect_vars(out),
            Expr::Binary(_, a, b) => {
                a.collect_vars(out);
                b.collect_vars(out);
            }
            Expr::Call(_, args) => {
                for a in args {
                    a.collect_vars(out);
                }
            }
        }
    }
}

/// Collect variable identifiers referenced by an expression.
pub fn referenced_vars(src: &str) -> Result<BTreeSet<String>, ExprError> {
    let expr = parse(src)?;
    let mut vars = BTreeSet::new();
    expr.collect_vars(&mut vars);
    Ok(vars)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eval(src: &str, vars: &[(&str, f64)]) -> Result<f64, ExprError> {
        let expr = parse(src)?;
        expr.eval(&mut |name| {
            vars.iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| *v)
                .ok_or_else(|| ExprError::UnknownVariable(name.to_string()))
        })
    }

    #[test]
    fn arithmetic_and_precedence() {
        assert_eq!(eval("1 + 2 * 3", &[]).unwrap(), 7.0);
        assert_eq!(eval("(1 + 2) * 3", &[]).unwrap(), 9.0);
        assert_eq!(eval("-2 * -3", &[]).unwrap(), 6.0);
        assert_eq!(eval("7 / 2", &[]).unwrap(), 3.5);
    }

    #[test]
    fn whitelisted_functions() {
        assert_eq!(eval("min(3, 5, 2)", &[]).unwrap(), 2.0);
        assert_eq!(eval("max(3, 5, 2)", &[]).unwrap(), 5.0);
        assert_eq!(eval("round(2.5)", &[]).unwrap(), 3.0);
        assert_eq!(eval("floor(2.9)", &[]).unwrap(), 2.0);
        assert_eq!(eval("ceil(2.1)", &[]).unwrap(), 3.0);
        assert_eq!(eval("clamp(9, 0, 5)", &[]).unwrap(), 5.0);
    }

    #[test]
    fn rejects_unsafe_or_invalid() {
        assert!(eval("foo(1)", &[]).is_err());
        assert!(eval("1 / 0", &[]).is_err());
        assert!(eval("SW + ", &[("SW", 1.0)]).is_err());
        assert!(eval("import(1)", &[]).is_err());
        assert!(eval("a ? b : c", &[]).is_err());
    }

    #[test]
    fn collects_references() {
        let vars = referenced_vars("round(min(SW, SH * k) + 1)").unwrap();
        assert_eq!(
            vars.into_iter().collect::<Vec<_>>(),
            vec!["SH".to_string(), "SW".to_string(), "k".to_string()]
        );
    }
}
