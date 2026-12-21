// Syntax check over the official Luau parser and compiler: parse, then
// compile, and report what loadstring/Roblox Studio would refuse. Nothing is
// ever run; there is no VM in this build.
#include "Luau/Ast.h"
#include "Luau/BytecodeBuilder.h"
#include "Luau/Compiler.h"
#include "Luau/ParseOptions.h"
#include "Luau/Parser.h"

#include <stdlib.h>
#include <string>

static std::string result;

static void addError(const Luau::Location& location, const char* message)
{
    result += std::to_string(location.begin.line + 1);
    result += '\t';
    result += std::to_string(location.begin.column + 1);
    result += '\t';
    result += message;
    result += '\n';
}

// "" when the source compiles; otherwise one "line\tcolumn\tmessage" line per
// error (1-based), parse errors first, at most maxErrors of them.
extern "C" const char* luau_check(const char* source, size_t size, int maxErrors)
{
    result.clear();

    Luau::Allocator allocator;
    Luau::AstNameTable names(allocator);
    Luau::ParseOptions parseOptions;
    Luau::ParseResult parsed = Luau::Parser::parse(source, size, names, allocator, parseOptions);

    if (!parsed.errors.empty())
    {
        int count = 0;
        for (const Luau::ParseError& error : parsed.errors)
        {
            if (count++ >= maxErrors)
                break;
            addError(error.getLocation(), error.getMessage().c_str());
        }
        return result.c_str();
    }

    try
    {
        Luau::BytecodeBuilder bytecode;
        Luau::CompileOptions compileOptions;
        Luau::compileOrThrow(bytecode, parsed, names, compileOptions);
    }
    catch (Luau::CompileError& error)
    {
        addError(error.getLocation(), error.what());
    }

    return result.c_str();
}

extern "C" void* luau_check_alloc(size_t size)
{
    return malloc(size);
}

extern "C" void luau_check_free(void* pointer)
{
    free(pointer);
}
