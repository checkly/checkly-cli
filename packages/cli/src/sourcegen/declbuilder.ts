import { Comment } from './comment.js'
import { Declaration, IdentifierDeclaration, VariableDeclarationOptions, VariableDeclaration, ExportDeclaration, LeadingCommentDeclaration, TrailingCommentDeclaration, ExportDeclarationOptions, FollowingStatementDeclaration } from './decl.js'
import { IdentifierValue } from './identifier.js'
import { Value } from './value.js'

export function decl (identifier: IdentifierValue, build: (builder: DeclarationBuilder) => void): Declaration {
  const builder = new DeclarationBuilder(identifier)
  build(builder)
  return builder.build()
}

export class DeclarationBuilder {
  #identifier: IdentifierValue
  #decl: Declaration

  constructor (identifier: IdentifierValue) {
    this.#identifier = identifier
    this.#decl = new IdentifierDeclaration(identifier)
  }

  variable (value: Value, options?: VariableDeclarationOptions): this {
    this.#decl = new VariableDeclaration(this.#identifier, value, options)
    return this
  }

  export (options?: ExportDeclarationOptions): this {
    this.#decl = new ExportDeclaration(this.#decl, options)
    return this
  }

  /** Follows the declaration with `statement`, after a blank line (see `FollowingStatementDeclaration`). */
  followedBy (statement: string): this {
    this.#decl = new FollowingStatementDeclaration(this.#decl, statement)
    return this
  }

  leadingComment (comment: Comment): this {
    this.#decl = new LeadingCommentDeclaration(comment, this.#decl)
    return this
  }

  trailingComment (comment: Comment): this {
    this.#decl = new TrailingCommentDeclaration(comment, this.#decl)
    return this
  }

  build (): Declaration {
    return this.#decl
  }
}
